/**
 * Connections between brain sections (`shared`, `projects/<key>`): the `brain_link` index of
 * markdown links, rebuilt per brain on reindex, and the candidates `uruk dream links` reports.
 * Same-ref candidates need DREAM.md's ref kinds and come from `@uruk/dream`, not from here.
 */
import { posix } from "node:path";
import type { BrainManager } from "./brains.js";
import type { Db } from "./db.js";
import type { LinkKind } from "./model.js";
import { now } from "./paths.js";

export interface LinkCandidate {
	kind: LinkKind;
	/** The sections involved, sorted. */
	sections: string[];
	/** What connects them: paths, links, ticket edges or the shared title. */
	evidence: string[];
	/** When the link was first indexed (markdown links only). */
	created_at: string | null;
}

export interface MarkdownLink {
	from_path: string;
	to_path: string;
	/** The link as written. */
	evidence: string;
}

const LINK_RE = /\[[^\]\n]*\]\(([^)\s]+)\)/g;
const SCHEME_RE = /^[A-Za-z][\w+.-]*:/;
const HEADING_RE = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t#]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
/** Index files share titles in every section ("Reference", "Working"): never duplicates. */
const INDEX_FILES = new Set(["CLAUDE.md", "README.md"]);

/**
 * The section of a brain-relative path: `shared` or `projects/<key>`; `null` above the
 * sections (the top index, `projects/README.md`). `dir` marks a directory path, so
 * `projects/<key>` itself is in its section.
 */
export function sectionOf(rel: string, dir = false): string | null {
	const parts = rel.split("/");
	if (parts[0] === "shared" && (dir || parts.length > 1)) return "shared";
	if (parts[0] === "projects" && parts.length > (dir ? 1 : 2)) {
		return `projects/${parts[1]}`;
	}
	return null;
}

/**
 * Relative markdown links in `body` (a doc at `fromPath`) that land in a different section.
 * URLs, absolute paths, pure anchors and links climbing out of the brain are ignored.
 */
export function crossSectionLinks(
	fromPath: string,
	body: string,
): MarkdownLink[] {
	const from = sectionOf(fromPath);
	if (from === null) return [];
	const out: MarkdownLink[] = [];
	for (const m of body.matchAll(LINK_RE)) {
		const raw = m[1] as string;
		const target = raw.replace(/[#?].*$/, "");
		if (target === "" || SCHEME_RE.test(target) || target.startsWith("/")) {
			continue;
		}
		const joined = posix.normalize(posix.join(posix.dirname(fromPath), target));
		if (joined === ".." || joined.startsWith("../")) continue;
		const dir = target.endsWith("/");
		const to = joined.replace(/\/+$/, "");
		const section = sectionOf(to, dir);
		if (section !== null && section !== from) {
			out.push({ from_path: fromPath, to_path: to, evidence: m[0] });
		}
	}
	return out;
}

/**
 * Rebuild `brain_link` for one brain from its indexed docs: rows for links that are gone are
 * deleted, new ones inserted; a link still present keeps its `created_at`. Run inside the
 * reindex transaction.
 */
export function rebuildLinks(db: Db, brainId: number): void {
	const docs = db
		.prepare("SELECT rel_path, body FROM brain_doc WHERE brain_id = ?")
		.all(brainId) as { rel_path: string; body: string }[];
	const found = new Map<string, MarkdownLink>();
	for (const doc of docs) {
		for (const link of crossSectionLinks(doc.rel_path, doc.body)) {
			const key = `${link.from_path}\0${link.to_path}`;
			if (!found.has(key)) found.set(key, link);
		}
	}
	const stored = db
		.prepare("SELECT from_path, to_path FROM brain_link WHERE brain_id = ?")
		.all(brainId) as { from_path: string; to_path: string }[];
	const remove = db.prepare(
		"DELETE FROM brain_link WHERE brain_id = ? AND from_path = ? AND to_path = ? AND kind = 'markdown'",
	);
	for (const row of stored) {
		if (!found.delete(`${row.from_path}\0${row.to_path}`)) {
			remove.run(brainId, row.from_path, row.to_path);
		}
	}
	const insert = db.prepare(
		"INSERT INTO brain_link (brain_id, from_path, to_path, kind, evidence, created_at) VALUES (?, ?, ?, 'markdown', ?, ?)",
	);
	const at = now();
	for (const link of found.values()) {
		insert.run(brainId, link.from_path, link.to_path, link.evidence, at);
	}
}

/** The connection candidates core can see for one brain. */
export class BrainLinkManager {
	constructor(
		private readonly db: Db,
		private readonly brains: BrainManager,
	) {}

	/**
	 * Markdown links, ticket edges and parents across projects in this brain, and duplicate
	 * titles, in that order. Reads the index as it is: callers reindex first when it matters.
	 */
	candidates(name: string): LinkCandidate[] {
		const brain = this.brains.row(name);
		return [
			...this.markdown(brain.id),
			...this.tickets(brain.id),
			...this.duplicates(brain.id),
		];
	}

	/** Markdown links indexed after `since` (all when `since` is null). */
	countSince(name: string, since: string | null): number {
		const brain = this.brains.row(name);
		const row = this.db
			.prepare(
				"SELECT count(*) AS n FROM brain_link WHERE brain_id = ? AND (? IS NULL OR created_at > ?)",
			)
			.get(brain.id, since, since) as { n: number };
		return row.n;
	}

	private markdown(brainId: number): LinkCandidate[] {
		const rows = this.db
			.prepare(
				`SELECT from_path, to_path, evidence, created_at FROM brain_link
				 WHERE brain_id = ? ORDER BY from_path, to_path`,
			)
			.all(brainId) as (MarkdownLink & { created_at: string })[];
		return rows.map((r) => ({
			kind: "markdown",
			sections: sorted([
				sectionOf(r.from_path) as string,
				sectionOf(r.to_path, true) as string,
			]),
			evidence: [r.from_path, r.to_path, r.evidence],
			created_at: r.created_at,
		}));
	}

	/** `blocks` and `relates_to` edges, and parents, between two projects of this brain. */
	private tickets(brainId: number): LinkCandidate[] {
		const section = (p: string) =>
			`COALESCE(${p}.brain_section, 'projects/' || ${p}.key)`;
		const rows = this.db
			.prepare(
				`SELECT pa.key || '-' || ta.seq AS a, e.kind AS kind, pb.key || '-' || tb.seq AS b,
					${section("pa")} AS sa, ${section("pb")} AS sb
				 FROM edge e
				 JOIN ticket ta ON ta.id = e.source_id JOIN project pa ON pa.id = ta.project_id
				 JOIN ticket tb ON tb.id = e.target_id JOIN project pb ON pb.id = tb.project_id
				 WHERE pa.brain_id = ? AND pb.brain_id = ? AND pa.id <> pb.id
				 UNION ALL
				 SELECT pa.key || '-' || ta.seq, 'parent of', pb.key || '-' || tb.seq,
					${section("pa")}, ${section("pb")}
				 FROM ticket tb
				 JOIN ticket ta ON ta.id = tb.parent_id JOIN project pa ON pa.id = ta.project_id
				 JOIN project pb ON pb.id = tb.project_id
				 WHERE pa.brain_id = ? AND pb.brain_id = ? AND pa.id <> pb.id
				 ORDER BY 1, 2, 3`,
			)
			.all(brainId, brainId, brainId, brainId) as {
			a: string;
			kind: string;
			b: string;
			sa: string;
			sb: string;
		}[];
		return rows.map((r) => ({
			kind: "ticket",
			sections: sorted([r.sa, r.sb]),
			evidence: [`${r.a} ${r.kind.replace("_", " ")} ${r.b}`],
			created_at: null,
		}));
	}

	/**
	 * Doc titles and headings whose normalized text (lowercase, letters and digits only, words
	 * single-spaced) is equal in two or more sections. Texts under two words and index files
	 * (`CLAUDE.md`, `README.md`) are left out: they repeat by design.
	 */
	private duplicates(brainId: number): LinkCandidate[] {
		const docs = this.db
			.prepare(
				"SELECT rel_path, title, body FROM brain_doc WHERE brain_id = ? ORDER BY rel_path",
			)
			.all(brainId) as { rel_path: string; title: string; body: string }[];
		const groups = new Map<string, Set<string>>();
		for (const doc of docs) {
			const section = sectionOf(doc.rel_path);
			if (section === null || INDEX_FILES.has(posix.basename(doc.rel_path))) {
				continue;
			}
			for (const text of new Set([doc.title, ...headings(doc.body)])) {
				const key = normalizeTitle(text);
				if (key.split(" ").length < 2) continue;
				const where = groups.get(key) ?? new Set<string>();
				where.add(doc.rel_path);
				groups.set(key, where);
			}
		}
		const out: LinkCandidate[] = [];
		for (const [key, paths] of [...groups].sort(([a], [b]) =>
			a < b ? -1 : 1,
		)) {
			const sections = new Set([...paths].map((p) => sectionOf(p) as string));
			if (sections.size < 2) continue;
			out.push({
				kind: "duplicate",
				sections: sorted([...sections]),
				evidence: [key, ...[...paths].sort()],
				created_at: null,
			});
		}
		return out;
	}
}

/** Lowercase, letters and digits only, words single-spaced. */
export function normalizeTitle(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

/** ATX headings outside fenced code blocks. */
function headings(body: string): string[] {
	const out: string[] = [];
	let fence: string | null = null;
	for (const line of body.split(/\r?\n/)) {
		const marker = FENCE_RE.exec(line)?.[1];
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
		const h = HEADING_RE.exec(line)?.[1];
		if (h) out.push(h);
	}
	return out;
}

function sorted(xs: string[]): string[] {
	return [...new Set(xs)].sort();
}
