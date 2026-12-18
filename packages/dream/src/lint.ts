/** `lint`: the mechanical half of brain:dream's Lint pass. */
import { readdirSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { type Config, trimSlashes } from "./config.js";
import * as files from "./files.js";
import { compare, join, parent } from "./files.js";
import { type Layout, PROJECTS, SHARED } from "./layout.js";
import { allMatches, rustRegex } from "./regex.js";

const LONG_ENTRY_WORDS = 25;
const INDEX = "CLAUDE.md";
const LINE_REF_EXAMPLES = 5;

/**
 * `path/to/file.ext:123` or `file.ext:12-34` for a source file: line numbers go stale with the
 * next edit to that file.
 */
const LINE_REF_RE = rustRegex(
	String.raw`\b[\w./-]*\w\.(?:rs|go|py|ts|tsx|js|jsx|java|kt|rb|sol|sql|proto|lua|sh|ya?ml|tf):\d+(?:-\d+)?\b`,
	true,
);
/**
 * Follow-on citations that lean on a file named earlier: `` `:84` ``, `(:464-505)`, or an
 * abbreviated file alias such as `(WWM:455-457)`.
 */
const FOLLOW_ON_RE = rustRegex(
	String.raw`\x60:\d+(?:-\d+)?\x60|\((?:[A-Z][A-Z0-9]{1,5})?:\d+(?:-\d+)?\)`,
	true,
);

export interface LintReport {
	broken_links: BrokenLink[];
	missing_from_index: IndexedFile[];
	orphans: IndexedFile[];
	long_index_entries: LongEntry[];
	empty_folders: string[];
	unlisted_folders: string[];
	/** Kept docs (durable, orientation, procedure) citing source lines as `file:line`. */
	line_refs: LineRefs[];
}

export interface LineRefs {
	file: string;
	count: number;
	/** The first few. */
	examples: LineRef[];
}

export interface LineRef {
	line: number;
	ref: string;
}

export interface BrokenLink {
	file: string;
	line: number;
	link: string;
	resolved: string | null;
}

export interface IndexedFile {
	file: string;
	index: string;
}

export interface LongEntry {
	file: string;
	line: number;
	words: number;
}

export function lint(brain: string, cfg: Config, layout: Layout): LintReport {
	const all = files.walk(brain);
	const fileset = new Set(all);
	const dirs = new Set(all.map(parent));

	const linkedFrom = new Map<string, Set<string>>();
	const brokenLinks: BrokenLink[] = [];
	for (const rel of all.filter(files.isText)) {
		for (const link of files.links(rel, files.read(brain, rel))) {
			const t = link.target;
			if (t !== null && (fileset.has(t) || dirs.has(t))) {
				let from = linkedFrom.get(t);
				if (!from) {
					from = new Set();
					linkedFrom.set(t, from);
				}
				from.add(rel);
			} else if (t === null || !layout.isAbsent(t)) {
				brokenLinks.push({
					file: rel,
					line: link.line,
					link: link.raw,
					resolved: t,
				});
			}
		}
	}

	const coverage = indexCoverage(cfg, layout, all, fileset, linkedFrom);
	return {
		broken_links: brokenLinks,
		missing_from_index: coverage.missing,
		orphans: coverage.orphans,
		long_index_entries: longEntries(brain, all),
		empty_folders: emptyFolders(brain),
		unlisted_folders: unlistedFolders(cfg, layout, all),
		line_refs: lineRefs(brain, cfg, layout, all),
	};
}

/** `file:line` citations in kept docs, outside fenced code blocks. */
function lineRefs(
	brain: string,
	cfg: Config,
	layout: Layout,
	all: string[],
): LineRefs[] {
	const kept = (["durable", "orientation", "procedure"] as const).flatMap((r) =>
		layout.folders(cfg, r),
	);
	const out: LineRefs[] = [];
	for (const rel of all) {
		const inKept = kept.some((f) => rel.startsWith(`${f}/`));
		if (!inKept || !files.isText(rel) || layout.isOffLimits(cfg, rel)) continue;
		const refs: LineRef[] = [];
		let fenced = false;
		files.lines(files.read(brain, rel)).forEach((line, i) => {
			const t = line.trimStart();
			if (t.startsWith("```") || t.startsWith("~~~")) {
				fenced = !fenced;
				return;
			}
			if (fenced) return;
			const found = [
				...allMatches(LINE_REF_RE, line),
				...allMatches(FOLLOW_ON_RE, line),
			];
			// Stable sort: at equal starts the file:line match stays first, as in ur.
			found.sort((a, b) => a.index - b.index);
			for (const m of found) refs.push({ line: i + 1, ref: m[0] });
		});
		if (refs.length > 0) {
			out.push({
				file: rel,
				count: refs.length,
				examples: refs.slice(0, LINE_REF_EXAMPLES),
			});
		}
	}
	return out;
}

/** The nearest `CLAUDE.md` above `rel`, excluding the root orientation file. */
function indexFor(rel: string, fileset: Set<string>): string | null {
	let dir = parent(rel);
	while (dir !== "") {
		const idx = join(dir, INDEX);
		if (idx !== rel && fileset.has(idx)) return idx;
		dir = parent(dir);
	}
	return null;
}

/**
 * Files their index doesn't reach, and files nothing links to. A file counts as indexed when its
 * index links the file, its folder, or its folder's `README.md` (a stream's entry).
 */
function indexCoverage(
	cfg: Config,
	layout: Layout,
	all: string[],
	fileset: Set<string>,
	linkedFrom: Map<string, Set<string>>,
): { missing: IndexedFile[]; orphans: IndexedFile[] } {
	const linksTo = (target: string, from: string) =>
		linkedFrom.get(target)?.has(from) ?? false;
	const missing: IndexedFile[] = [];
	const orphans: IndexedFile[] = [];
	for (const rel of all) {
		if (
			!rel.endsWith(".md") ||
			rel.endsWith(INDEX) ||
			layout.isOffLimits(cfg, rel)
		)
			continue;
		const index = indexFor(rel, fileset);
		if (index === null) continue;
		const dir = parent(rel);
		if (![rel, join(dir, "README.md"), dir].some((t) => linksTo(t, index))) {
			missing.push({ file: rel, index });
		}
		const from = linkedFrom.get(rel);
		if (!from || ![...from].some((f) => f !== rel))
			orphans.push({ file: rel, index });
	}
	return { missing, orphans };
}

function longEntries(brain: string, all: string[]): LongEntry[] {
	const out: LongEntry[] = [];
	for (const idx of all.filter((f) => f.endsWith(INDEX))) {
		files.lines(files.read(brain, idx)).forEach((line, i) => {
			const t = line.trimStart();
			const isEntry = t.startsWith("- [") || t.startsWith("* [");
			const words = line.split(/\s+/).filter((w) => w !== "").length;
			if (isEntry && words > LONG_ENTRY_WORDS)
				out.push({ file: idx, line: i + 1, words });
		});
	}
	return out;
}

function emptyFolders(brain: string): string[] {
	const out: string[] = [];
	collectEmpty(brain, brain, out);
	return out.sort(compare);
}

/** Whether `dir` holds nothing but `.DS_Store`; records empty leaf folders. */
function collectEmpty(brain: string, dir: string, out: string[]): void {
	let hasContent = false;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const name = entry.name;
		if (
			name === ".DS_Store" ||
			(dir === brain && (name === ".git" || name === ".dream"))
		) {
			continue;
		}
		hasContent = true;
		if (entry.isDirectory()) collectEmpty(brain, pathJoin(dir, name), out);
	}
	if (!hasContent && dir !== brain) out.push(files.rel(brain, dir));
}

/**
 * Top-level folders of each section that DREAM.md does not list. In a sectioned brain, a
 * top-level folder other than `shared/` and `projects/` is reported too.
 */
function unlistedFolders(cfg: Config, layout: Layout, all: string[]): string[] {
	const listed = new Set(cfg.raw.folders.map((f) => trimSlashes(f.path)));
	const out = new Set<string>();
	for (const f of all) {
		const section = layout.sectionOf(f);
		if (section === null) {
			const top = f.includes("/") ? (f.split("/")[0] as string) : null;
			if (top !== null && top !== SHARED && top !== PROJECTS) out.add(top);
			continue;
		}
		const local = layout.local(f);
		if (!local.includes("/")) continue;
		const top = local.split("/")[0] as string;
		if (!listed.has(top)) out.add(join(section, top));
	}
	return [...out].sort(compare);
}
