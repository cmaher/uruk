/**
 * Dream reports: `<brain>/.dream/reports/YYYY-MM-DD.md`, the changelog the brain:dream skill
 * writes as it edits the brain. Sections are Markdown headings; a heading inside a fenced code
 * block (e.g. a quoted diff) is not a section boundary.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DreamError } from "./errors.js";
import { isDate, lines } from "./files.js";

/** Brain-relative directory holding the reports. */
export const REPORTS_DIR = ".dream/reports";
/** Heading for findings the agent could not act on. */
export const NEEDS_HUMAN = "Needs a human";

export interface Report {
	date: string;
	/** Brain-relative path, e.g. `.dream/reports/2026-01-15.md`. */
	path: string;
	text: string;
}

/** The newest report by filename date, or `null` when there are none yet. */
export function newestReport(brain: string): Report | null {
	const dir = join(brain, REPORTS_DIR);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new DreamError(`reading ${dir}: ${(e as Error).message}`);
	}
	const dates = names
		.filter(
			(n) => n.length === 13 && n.endsWith(".md") && isDate(n.slice(0, -3)),
		)
		.map((n) => n.slice(0, -3))
		.sort();
	const newest = dates.at(-1);
	return newest === undefined ? null : loadReport(brain, newest);
}

/** Read the report for `date`; it must be valid UTF-8. */
export function loadReport(brain: string, date: string): Report {
	const path = `${REPORTS_DIR}/${date}.md`;
	try {
		const bytes = readFileSync(join(brain, path));
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return { date, path, text };
	} catch (e) {
		throw new DreamError(`reading report ${path}: ${(e as Error).message}`);
	}
}

/** Subject of the commit a dream run makes for this report. */
export function runSubject(r: Report): string {
	return `brain:dream: ${r.date}`;
}

type Heading = [level: number, text: string];

/**
 * Body of the first section titled `title` (any level) in the report's last run (from its last
 * level-1 heading, since a second run on the same day appends a new `# Dream report` block), up
 * to the next heading of the same or a higher level. `null` when there is no such heading.
 */
export function section(r: Report, title: string): string | null {
	const all = linesWithHeadings(r.text);
	let lastRun = 0;
	all.forEach(([, h], i) => {
		if (h && h[0] === 1) lastRun = i;
	});
	let body: { level: number; lines: string[] } | null = null;
	for (const [line, h] of all.slice(lastRun)) {
		if (body === null) {
			if (h && h[1] === title) body = { level: h[0], lines: [] };
		} else if (h && h[0] <= body.level) {
			break;
		} else {
			body.lines.push(line);
		}
	}
	return body === null ? null : body.lines.join("\n");
}

/** Each line with its heading when it is one outside a code fence. */
function linesWithHeadings(text: string): [string, Heading | null][] {
	let fenced = false;
	return lines(text).map((line) => {
		const t = line.trimStart();
		if (t.startsWith("```") || t.startsWith("~~~")) {
			fenced = !fenced;
			return [line, null];
		}
		return [line, fenced ? null : heading(line)];
	});
}

function heading(line: string): Heading | null {
	const level = /^#*/.exec(line)?.[0].length ?? 0;
	if (level < 1 || level > 6) return null;
	const rest = line.slice(level);
	return rest === "" || rest.startsWith(" ") ? [level, rest.trim()] : null;
}

/**
 * The items of a section: each top-level list item (`-`, `*`, `+`, `1.`, `1)`) with its
 * continuation lines, and each other paragraph. Markers are stripped; nested lines are kept.
 */
export function items(sectionText: string): string[] {
	const out: string[] = [];
	let afterBlank = true;
	for (const line of lines(sectionText)) {
		const trimmed = line.trimStart();
		if (trimmed === "") {
			afterBlank = true;
			continue;
		}
		const indented = line.length > trimmed.length;
		const rest = listItem(trimmed);
		const last = out.length - 1;
		if (!indented && rest !== null) out.push(rest.trimEnd());
		else if (last >= 0 && (indented || !afterBlank)) {
			out[last] = `${out[last]}\n${line.trimEnd()}`;
		} else out.push(trimmed.trimEnd());
		afterBlank = false;
	}
	return out;
}

/** The text after a list marker, or `null` when `line` is not a list item. */
function listItem(line: string): string | null {
	for (const marker of ["- ", "* ", "+ "]) {
		if (line.startsWith(marker)) return line.slice(marker.length);
	}
	const m = /^\d+[.)] /.exec(line);
	return m ? line.slice(m[0].length) : null;
}
