import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join as pathJoin } from "node:path";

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

const WILDCARD = /[*?[]/;

/**
 * Every existing path matching an absolute glob pattern, sorted, like Rust's `glob::glob`:
 * wildcards match per path component (dot entries included) and `**` spans any number of
 * directories. Unreadable directories match nothing.
 */
export function expandGlob(pattern: string): string[] {
	const parts = pattern.split("/").filter((p) => p !== "");
	let paths = [pattern.startsWith("/") ? "/" : "."];
	for (const part of parts) {
		const next: string[] = [];
		for (const base of paths) {
			if (part === "**") {
				next.push(base, ...descendantDirs(base));
			} else if (!WILDCARD.test(part)) {
				const p = pathJoin(base, part);
				if (existsSync(p)) next.push(p);
			} else {
				const g = new Glob(part);
				for (const name of readDirOrEmpty(base)) {
					if (g.matches(name)) next.push(pathJoin(base, name));
				}
			}
		}
		paths = [...new Set(next)];
	}
	return paths.sort();
}

function readDirOrEmpty(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		// Not a directory, or unreadable: as in `glob::glob`, it contributes no matches.
		return [];
	}
}

/**
 * Directories below `dir`, following symlinked directories as `glob::glob`'s `**` does. A link
 * back to a directory already on the path (a loop) is not descended again.
 */
function descendantDirs(dir: string, ancestors = realpaths([dir])): string[] {
	return readDirOrEmpty(dir).flatMap((name) => {
		const p = pathJoin(dir, name);
		const real = realDir(p);
		if (real === null || ancestors.has(real)) return [];
		return [p, ...descendantDirs(p, new Set([...ancestors, real]))];
	});
}

function realpaths(dirs: string[]): Set<string> {
	return new Set(dirs.flatMap((d) => realDir(d) ?? []));
}

/** The real path of `p` when it is (or links to) a directory; `null` on any error. */
function realDir(p: string): string | null {
	try {
		return statSync(p).isDirectory() ? realpathSync(p) : null;
	} catch {
		return null;
	}
}
