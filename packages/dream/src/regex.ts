/**
 * DREAM.md patterns (and ur's own) are Rust `regex` syntax. This translates them to Unicode-mode
 * JavaScript (`u` flag) with Rust's meaning:
 * - `(?P<name>…)` groups and leading inline flags such as `(?m)`; a flag group later in the
 *   pattern is an error.
 * - `\w`, `\d`, `\b` and their negations are Unicode-aware, as in Rust (JavaScript's are ASCII).
 * - POSIX classes `[[:digit:]]` (ASCII, as in Rust) and `\pL` one-letter properties.
 * - Escaped punctuation JavaScript's `u` mode rejects (`\#`, `\&`, `\~`, `\-` outside a class)
 *   becomes the literal character.
 */

/** A compiled pattern and its named groups, in source order. */
export interface CompiledRegex {
	source: string;
	regex: RegExp;
	names: string[];
}

const LEADING_FLAGS = /^\(\?([a-zA-Z]+)\)/;
const SUPPORTED_FLAGS: Record<string, string> = { i: "i", m: "m", s: "s" };
/** Characters JavaScript's `u` mode lets you escape outside a class. */
const SYNTAX = new Set("^$\\.*+?()[]{}|/");

/** Rust's Unicode `\w`, as class contents. */
const WORD = String.raw`\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}`;
const W = `[${WORD}]`;
const CLASS_ESCAPES: Record<string, string> = {
	w: WORD,
	d: String.raw`\p{Nd}`,
};
const ESCAPES: Record<string, string> = {
	w: W,
	W: `[^${WORD}]`,
	d: String.raw`\p{Nd}`,
	D: String.raw`\P{Nd}`,
	b: `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`,
	B: `(?:(?<=${W})(?=${W})|(?<!${W})(?!${W}))`,
};
/** Rust's POSIX classes (ASCII-only), as class contents. */
const POSIX: Record<string, string> = {
	alpha: "A-Za-z",
	digit: "0-9",
	alnum: "0-9A-Za-z",
	upper: "A-Z",
	lower: "a-z",
	space: String.raw`\t\n\v\f\r `,
	punct: String.raw`!-\/:-@\[-\x60\{-~`,
	xdigit: "0-9A-Fa-f",
	word: "0-9A-Za-z_",
};

/** Compile a Rust-syntax pattern into a JavaScript RegExp (global unless `global` is false). */
export function compileRust(pattern: string, global = true): CompiledRegex {
	let rest = pattern;
	const flags = new Set<string>(global ? ["g", "u"] : ["u"]);
	for (let m = LEADING_FLAGS.exec(rest); m; m = LEADING_FLAGS.exec(rest)) {
		for (const f of m[1] ?? "") {
			const js = SUPPORTED_FLAGS[f];
			if (js === undefined) {
				throw new Error(
					`unsupported inline flag (?${f}) in ${JSON.stringify(pattern)}`,
				);
			}
			flags.add(js);
		}
		rest = rest.slice(m[0].length);
	}
	try {
		const { source, names } = translate(rest);
		return {
			source: pattern,
			regex: new RegExp(source, [...flags].join("")),
			names,
		};
	} catch (e) {
		throw new Error(`${JSON.stringify(pattern)}: ${(e as Error).message}`);
	}
}

/** A Rust-syntax pattern as a JavaScript RegExp, for ur's own fixed patterns. */
export function rustRegex(pattern: string, global = false): RegExp {
	return compileRust(pattern, global).regex;
}

function translate(pattern: string): { source: string; names: string[] } {
	const names: string[] = [];
	let out = "";
	let inClass = false;
	let i = 0;
	while (i < pattern.length) {
		const ch = pattern[i] as string;
		if (ch === "\\") {
			const [text, used] = translateEscape(pattern, i + 1, inClass);
			out += text;
			i += 1 + used;
			continue;
		}
		if (inClass) {
			const posix = /^\[:(\^?)([a-z]+):\]/.exec(pattern.slice(i));
			if (posix) {
				const body = POSIX[posix[2] as string];
				if (body === undefined || posix[1] === "^") {
					throw new Error(`unsupported class [:${posix[1]}${posix[2]}:]`);
				}
				out += body;
				i += posix[0].length;
				continue;
			}
			if (ch === "[")
				throw new Error("nested character classes are not supported");
			if (ch === "]") inClass = false;
			out += ch;
			i += 1;
			continue;
		}
		if (ch === "[") {
			inClass = true;
			out += ch;
			i += 1;
			if (pattern[i] === "^") {
				out += "^";
				i += 1;
			}
			// A `]` first in a class is literal in Rust; JavaScript would close the class.
			if (pattern[i] === "]") {
				out += "\\]";
				i += 1;
			}
			continue;
		}
		const named = /^\(\?P?<([A-Za-z_][A-Za-z0-9_]*)>/.exec(pattern.slice(i));
		if (named) {
			names.push(named[1] as string);
			out += `(?<${named[1]}>`;
			i += named[0].length;
			continue;
		}
		if (/^\(\?[a-zA-Z-]+\)/.test(pattern.slice(i))) {
			throw new Error(
				"inline flags are only supported at the start of a pattern",
			);
		}
		out += ch;
		i += 1;
	}
	return { source: out, names };
}

/** The translation of the escape starting at `pattern[at]` and how many characters it used. */
function translateEscape(
	pattern: string,
	at: number,
	inClass: boolean,
): [string, number] {
	const c = pattern[at];
	if (c === undefined) throw new Error("trailing backslash");
	if (c === "p" || c === "P") {
		const braced = /^\{[^}]*\}/.exec(pattern.slice(at + 1));
		if (braced) return [`\\${c}${braced[0]}`, 1 + braced[0].length];
		const letter = pattern[at + 1];
		if (letter === undefined) throw new Error(`\\${c} needs a property`);
		return [`\\${c}{${letter}}`, 2];
	}
	if (c === "x" && pattern[at + 1] === "{") {
		const end = pattern.indexOf("}", at);
		if (end < 0) throw new Error("unclosed \\x{");
		return [`\\u${pattern.slice(at + 1, end + 1)}`, end - at + 1];
	}
	const mapped = inClass ? CLASS_ESCAPES[c] : ESCAPES[c];
	if (mapped !== undefined) return [mapped, 1];
	if (inClass && (c === "W" || c === "D")) {
		throw new Error(`\\${c} inside a character class is not supported`);
	}
	if (/[A-Za-z0-9]/.test(c)) return [`\\${c}`, 1];
	// Escaped punctuation: keep the escape only where `u` mode allows it.
	if (SYNTAX.has(c) || (inClass && c === "-")) return [`\\${c}`, 1];
	return [c, 1];
}

/**
 * Like Rust's `regex::escape`, for interpolating a value into a pattern compiled by
 * `compileRust`: every character with a meaning in a pattern is escaped.
 */
export function escapeRegex(text: string): string {
	return text.replace(/[\\.+*?()|[\]{}^$/]/g, "\\$&");
}

/** Every match of `re` in `text` (the regex must be global). */
export function allMatches(re: RegExp, text: string): RegExpExecArray[] {
	re.lastIndex = 0;
	return [...text.matchAll(re)];
}
