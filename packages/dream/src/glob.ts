/**
 * Glob patterns with the semantics `ur dream` got from Rust's `glob::Pattern::matches`:
 * `?` is one character, `*` any run of characters (including `/`), `**` a whole path
 * component spanning any number of directories, `[...]` / `[!...]` a character class.
 */
export class Glob {
	private readonly re: RegExp;

	constructor(readonly pattern: string) {
		this.re = new RegExp(`^${globToRegex(pattern)}$`, "s");
	}

	matches(path: string): boolean {
		return this.re.test(path);
	}
}

function globToRegex(pattern: string): string {
	let out = "";
	let i = 0;
	while (i < pattern.length) {
		const ch = pattern[i] as string;
		if (ch === "*") {
			let n = 0;
			while (pattern[i + n] === "*") n += 1;
			if (n >= 3)
				throw new Error(
					`wildcards are either regular \`*\` or recursive \`**\``,
				);
			if (n === 2) {
				const startOk = i === 0 || pattern[i - 1] === "/";
				const after = pattern[i + 2];
				if (!startOk || (after !== undefined && after !== "/")) {
					throw new Error(
						"recursive wildcards must form a single path component",
					);
				}
				if (after === "/") {
					out += "(?:.*/)?";
					i += 3;
				} else {
					out += ".*";
					i += 2;
				}
				continue;
			}
			out += ".*";
			i += 1;
			continue;
		}
		if (ch === "?") {
			out += ".";
			i += 1;
			continue;
		}
		if (ch === "[") {
			const end = classEnd(pattern, i);
			if (end < 0) throw new Error("invalid range pattern");
			let body = pattern.slice(i + 1, end);
			const negate = body.startsWith("!");
			if (negate) body = body.slice(1);
			const escaped = body.replace(/[\\\]^]/g, "\\$&");
			out += `[${negate ? "^" : ""}${escaped}]`;
			i = end + 1;
			continue;
		}
		out += ch.replace(/[\\.+*?()|[\]{}^$/]/g, "\\$&");
		i += 1;
	}
	return out;
}

/** Index of the `]` closing the class opened at `start`; a `]` first in the class is literal. */
function classEnd(pattern: string, start: number): number {
	let j = start + 1;
	if (pattern[j] === "!") j += 1;
	if (pattern[j] === "]") j += 1;
	const end = pattern.indexOf("]", j);
	return end;
}
