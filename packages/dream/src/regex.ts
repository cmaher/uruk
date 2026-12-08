/**
 * DREAM.md patterns are written in Rust `regex` syntax (`ur dream` compiled them with the
 * `regex` crate). This translates the parts that differ from JavaScript: `(?P<name>…)` groups
 * and leading inline flags such as `(?m)`. Anything JavaScript cannot compile is an error.
 */

/** A compiled pattern and its named groups, in source order. */
export interface CompiledRegex {
	source: string;
	regex: RegExp;
	names: string[];
}

const LEADING_FLAGS = /^\(\?([a-zA-Z]+)\)/;
const SUPPORTED_FLAGS: Record<string, string> = { i: "i", m: "m", s: "s" };

/** Compile a Rust-syntax pattern into a global JavaScript RegExp. */
export function compileRust(pattern: string): CompiledRegex {
	let rest = pattern;
	const flags = new Set<string>(["g"]);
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
	const { source, names } = translate(rest);
	try {
		return {
			source: pattern,
			regex: new RegExp(source, [...flags].join("")),
			names,
		};
	} catch (e) {
		throw new Error(`${JSON.stringify(pattern)}: ${(e as Error).message}`);
	}
}

/** Rewrite `(?P<name>` to `(?<name>` outside escapes, collecting group names. */
function translate(pattern: string): { source: string; names: string[] } {
	const names: string[] = [];
	let out = "";
	let i = 0;
	while (i < pattern.length) {
		const ch = pattern[i];
		if (ch === "\\") {
			out += pattern.slice(i, i + 2);
			i += 2;
			continue;
		}
		const named = /^\(\?P?<([A-Za-z_][A-Za-z0-9_]*)>/.exec(pattern.slice(i));
		if (named) {
			names.push(named[1] as string);
			out += `(?<${named[1]}>`;
			i += named[0].length;
			continue;
		}
		out += ch;
		i += 1;
	}
	return { source: out, names };
}

/** Like Rust's `regex::escape`: every regex metacharacter gets a backslash. */
export function escapeRegex(text: string): string {
	return text.replace(/[\\.+*?()|[\]{}^$#&\-~]/g, "\\$&");
}

/** Every match of `re` in `text` (the regex must be global). */
export function allMatches(re: RegExp, text: string): RegExpExecArray[] {
	re.lastIndex = 0;
	return [...text.matchAll(re)];
}
