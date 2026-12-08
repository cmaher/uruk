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
		scan.files.push({ rel_path: path, mtime_ms: Math.floor(stat.mtimeMs) });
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
 * Frontmatter `title:` if present, else the first `# ` heading after the
 * frontmatter, else the file name without `.md`.
 */
export function docTitle(relPath: string, text: string): string {
	const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
	const fromFront = front?.[1]
		? /^title:\s*(.+?)\s*$/m.exec(front[1])?.[1]
		: undefined;
	const title = fromFront?.replace(/^(["'])(.*)\1$/, "$2").trim();
	if (title) return title;
	const rest = front ? text.slice(front[0].length) : text;
	const heading = /^#[ \t]+(.+?)[ \t#]*$/m.exec(rest)?.[1];
	return heading || basename(relPath, ".md");
}
