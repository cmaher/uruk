/** Brain file helpers: walking, links, frontmatter, git. */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join as pathJoin, relative, sep } from "node:path";
import { DreamError } from "./errors.js";
import { gitEnv } from "./git-env.js";
import { rustRegex } from "./regex.js";

const SKIP_DIRS = new Set([".git", ".dream"]);
const TEXT_EXTS = new Set(["md", "markdown", "txt"]);
/** Absolute links into the brain as ur workers saw it (the container mount point). */
const MOUNT_PREFIX = "/brain/";

// ur's patterns, in Rust syntax so `\w`, `\s` and `\d` keep their Unicode meaning.
const LINK_RE = rustRegex(String.raw`\[[^\]]*\]\(([^)\s]+)\)`, true);
/**
 * `@path` imports: the target must look like a path (contain `/` or `.`), so a line that starts
 * with an `@mention` is not mistaken for one.
 */
const IMPORT_RE = rustRegex(String.raw`(?m)^@(\S*[./]\S*)`, true);
const URL_RE = rustRegex(String.raw`^[A-Za-z][\w+.-]*:`);
const LAST_VERIFIED_RE = rustRegex(
	String.raw`(?mi)^Last verified:\s*(\d{4}-\d{2}-\d{2})`,
);
const FM_REF_RE = rustRegex(String.raw`^\s+-\s*([\w-]+)\s*:\s*(.+)$`);
const FM_KEY_RE = rustRegex(String.raw`^([\w-]+)\s*:\s*(.*)$`);
/** chrono's `%Y-%m-%d`: month and day take one or two digits. */
const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

/** Byte-order string comparison, the order Rust's sorted strings and `BTreeMap` keys use. */
export function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Relative `/`-separated paths of every file in the brain except `.git/` and `.dream/`. */
export function walk(brain: string): string[] {
	const out: string[] = [];
	walkInto(brain, brain, out);
	return out.sort(compare);
}

function walkInto(root: string, dir: string, out: string[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = pathJoin(dir, entry.name);
		// Never follow symlinked directories: a link back up the tree would loop.
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) walkInto(root, path, out);
		} else if (entry.name !== ".DS_Store") {
			out.push(rel(root, path));
		}
	}
}

export function rel(brain: string, path: string): string {
	return relative(brain, path).split(sep).join("/");
}

/** Parent directory of a relative path (`""` at the root). */
export function parent(relPath: string): string {
	const i = relPath.lastIndexOf("/");
	return i < 0 ? "" : relPath.slice(0, i);
}

export function join(dir: string, name: string): string {
	return dir === "" ? name : `${dir}/${name}`;
}

export function isText(relPath: string): boolean {
	const i = relPath.lastIndexOf(".");
	return i >= 0 && TEXT_EXTS.has(relPath.slice(i + 1).toLowerCase());
}

/**
 * A brain file's text, decoded lossily. A path that vanished or is a directory (a symlink to
 * one) reads as empty, as in ur; any other error propagates.
 */
export function read(brain: string, relPath: string): string {
	try {
		return readFileSync(pathJoin(brain, relPath)).toString("utf8");
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "EISDIR") return "";
		throw e;
	}
}

/** `str::lines`: split on `\n`, drop a `\r` before it, no trailing empty line. */
export function lines(text: string): string[] {
	if (text === "") return [];
	const out = text
		.split("\n")
		.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
	if (text.endsWith("\n")) out.pop();
	return out;
}

export interface Link {
	line: number;
	raw: string;
	/** Brain-relative target, or `null` when it points outside the brain. */
	target: string | null;
}

/** Every link from `relPath` that points at a brain file: markdown links and `@` imports. */
export function links(relPath: string, text: string): Link[] {
	const out: Link[] = [];
	const matches = [...text.matchAll(LINK_RE), ...text.matchAll(IMPORT_RE)];
	for (const m of matches) {
		const target = (m[1] ?? "").split("#")[0] ?? "";
		if (target === "" || URL_RE.test(target) || target.startsWith("~"))
			continue;
		let resolved: string | null;
		if (target.startsWith(MOUNT_PREFIX)) {
			resolved = normalize(target.slice(MOUNT_PREFIX.length));
		} else if (target.startsWith("/")) {
			continue;
		} else {
			resolved = normalize(join(parent(relPath), target));
		}
		out.push({
			line: countNewlines(text.slice(0, m.index)) + 1,
			raw: Array.from(m[0]).slice(0, 160).join(""),
			target: resolved,
		});
	}
	return out;
}

function countNewlines(text: string): number {
	let n = 0;
	for (const c of text) if (c === "\n") n += 1;
	return n;
}

/** Lexically normalize a relative path; `null` if it is absolute or climbs above the root. */
export function normalize(path: string): string | null {
	if (path.startsWith("/")) return null;
	const parts: string[] = [];
	for (const c of path.split("/")) {
		if (c === "" || c === ".") continue;
		if (c === "..") {
			if (parts.pop() === undefined) return null;
			continue;
		}
		parts.push(c);
	}
	return parts.join("/");
}

/**
 * Minimal YAML frontmatter: scalar `key: value` lines, and `refs:` / `ignore_refs:` / `sources:`
 * as `- kind: value` items.
 */
export interface Frontmatter {
	fields: Map<string, string>;
	refs: [string, string][];
	/** Ref-shaped strings in the stream that are not refs: never discovered, never checked. */
	ignore_refs: [string, string][];
	/** Durable docs: `- <repo>: <path>` items narrowing review's `changes_since`. */
	sources: [string, string][];
}

const LIST_KEYS = new Set(["refs", "ignore_refs", "sources"]);

export function frontmatter(text: string): Frontmatter | null {
	if (!text.startsWith("---\n")) return null;
	const body = text.slice(4);
	const end = body.indexOf("\n---");
	if (end < 0) return null;
	const fm: Frontmatter = {
		fields: new Map(),
		refs: [],
		ignore_refs: [],
		sources: [],
	};
	let key = "";
	for (const raw of lines(body.slice(0, end))) {
		const line = (raw.split(" #")[0] ?? "").trimEnd();
		if (line.trim() === "") continue;
		if (LIST_KEYS.has(key)) {
			const c = FM_REF_RE.exec(line);
			if (c) {
				fm[key as "refs" | "ignore_refs" | "sources"].push([
					c[1] as string,
					unquote(c[2] as string),
				]);
				continue;
			}
		}
		const c = FM_KEY_RE.exec(line);
		if (c) {
			key = c[1] as string;
			fm.fields.set(key, unquote(c[2] as string));
		}
	}
	return fm;
}

function unquote(s: string): string {
	return s.trim().replace(/^["']+|["']+$/g, "");
}

/** `last-verified` from frontmatter, else a `Last verified: YYYY-MM-DD` body line. */
export function lastVerified(
	text: string,
	fm: Frontmatter | null,
): string | null {
	const raw =
		fm?.fields.get("last-verified") ?? LAST_VERIFIED_RE.exec(text)?.[1];
	return raw === undefined ? null : parseDate(raw);
}

/**
 * A real calendar date as chrono's `%Y-%m-%d` reads it (`2026-1-5` too), written back as
 * `YYYY-MM-DD`; `null` when `text` is not one.
 */
export function parseDate(text: string): string | null {
	const m = DATE_RE.exec(text);
	if (!m) return null;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const date = new Date(Date.UTC(y, mo - 1, d));
	const valid =
		date.getUTCFullYear() === y &&
		date.getUTCMonth() === mo - 1 &&
		date.getUTCDate() === d;
	if (!valid) return null;
	const p = (n: number) => String(n).padStart(2, "0");
	return `${m[1]}-${p(mo)}-${p(d)}`;
}

/** Whether `text` is a date `parseDate` reads. */
export function isDate(text: string): boolean {
	return parseDate(text) !== null;
}

/**
 * Run git with `brain` as the working directory; trimmed stdout, or `null` when git fails (not
 * a repository, no git): callers treat that as "no history".
 */
export function git(brain: string, args: string[]): string | null {
	const out = spawnSync("git", args, {
		cwd: brain,
		encoding: "utf8",
		env: gitEnv(),
	});
	if (out.error || out.status !== 0) return null;
	return out.stdout.trim();
}

/**
 * Like `git`, but a failure is an error carrying git's stderr, and stdout is returned untrimmed
 * (porcelain output starts with significant spaces).
 */
export function gitChecked(dir: string, args: string[]): string {
	const out = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: gitEnv(),
	});
	if (out.error) {
		throw new DreamError(`running git ${args.join(" ")}: ${out.error.message}`);
	}
	if (out.status !== 0) {
		throw new DreamError(
			`git ${args.join(" ")} failed in ${dir}: ${out.stderr.trim()}`,
		);
	}
	return out.stdout;
}

/** Every file under `relPath` (itself when it is a file), as absolute paths. */
export function filesUnder(brain: string, relPath: string): string[] {
	const path = pathJoin(brain, relPath);
	const st = statSync(path, { throwIfNoEntry: false });
	if (st?.isFile()) return [path];
	if (!st?.isDirectory()) return [];
	const out: string[] = [];
	walkInto(path, path, out);
	return out.map((r) => pathJoin(path, r));
}
