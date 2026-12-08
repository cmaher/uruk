import {
	type Dirent,
	readdirSync,
	readFileSync,
	type Stats,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";

/** Files larger than this are skipped (and counted), never read. */
export const MAX_DOC_BYTES = 1024 * 1024;

/** A markdown file found by a scan. */
export interface ScannedFile {
	/** Relative to the brain root, `/`-separated. */
	rel_path: string;
	mtime_ms: number;
	size: number;
}

export interface Scan {
	files: ScannedFile[];
	/** Unreadable entries, too-large files and unlistable directories. */
	skipped: number;
}

/**
 * Every `*.md` file under `root`. Skips dot-directories (`.git`, `.dream`, …)
 * and `node_modules`, never follows symlinked directories (a symlinked file
 * is indexed), and counts files over {@link MAX_DOC_BYTES} or that cannot be
 * stat'ed or listed as skipped.
 */
export function scanMarkdown(root: string): Scan {
	const scan: Scan = { files: [], skipped: 0 };
	walk(root, "", scan);
	return scan;
}

function walk(root: string, rel: string, scan: Scan): void {
	let entries: Dirent[];
	try {
		entries = readdirSync(join(root, rel), { withFileTypes: true });
	} catch {
		scan.skipped++;
		return;
	}
	for (const entry of entries) {
		const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
		if (entry.isDirectory()) {
			if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
				walk(root, path, scan);
			}
			continue;
		}
		if (!entry.name.endsWith(".md")) continue;
		if (!entry.isFile() && !entry.isSymbolicLink()) continue;
		let stat: Stats;
		try {
			stat = statSync(join(root, path));
		} catch {
			scan.skipped++;
			continue;
		}
		if (!stat.isFile()) continue;
		if (stat.size > MAX_DOC_BYTES) {
			scan.skipped++;
			continue;
		}
		scan.files.push({
			rel_path: path,
			mtime_ms: Math.floor(stat.mtimeMs),
			size: stat.size,
		});
	}
}

/** The file's text, or null when it cannot be read (counted as skipped by the caller). */
export function readDoc(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

/**
 * Frontmatter `title:` if present (a plain or quoted scalar; block scalars
 * and empty values fall through), else the first `# ` heading after the
 * frontmatter and outside fenced code blocks, else the file name without `.md`.
 */
export function docTitle(relPath: string, raw: string): string {
	const text = raw.replace(/^\uFEFF/, "");
	const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
	const value = front?.[1]
		? /^title:[ \t]*(.*?)[ \t]*$/m.exec(front[1])?.[1]
		: undefined;
	const title = value === undefined ? "" : frontmatterScalar(value);
	if (title) return title;
	return (
		firstHeading(front ? text.slice(front[0].length) : text) ||
		basename(relPath, ".md")
	);
}

/** A one-line YAML scalar's text; "" for block scalars (`|`, `>`) and empty values. */
function frontmatterScalar(value: string): string {
	if (/^[|>]/.test(value)) return "";
	const single = /^'((?:[^']|'')*)'/.exec(value);
	if (single?.[1] !== undefined) return single[1].replaceAll("''", "'").trim();
	const double = /^"((?:[^"\\]|\\.)*)"/.exec(value);
	if (double?.[1] !== undefined)
		return double[1].replace(/\\(.)/g, "$1").trim();
	return value.replace(/\s+#.*$/, "").trim();
}

/** The first ATX `# ` heading outside ``` / ~~~ fences. */
function firstHeading(text: string): string {
	let fence: string | null = null;
	for (const line of text.split(/\r?\n/)) {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence !== null) {
			if (
				marker !== undefined &&
				marker[0] === fence[0] &&
				marker.length >= fence.length
			) {
				fence = null;
			}
			continue;
		}
		if (marker) {
			fence = marker;
			continue;
		}
		const heading = /^#[ \t]+(.+?)[ \t#]*$/.exec(line)?.[1];
		if (heading) return heading;
	}
	return "";
}
