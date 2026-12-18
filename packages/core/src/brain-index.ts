import { statSync } from "node:fs";
import { join } from "node:path";
import {
	docTitle,
	readDoc,
	type ScannedFile,
	scanMarkdown,
} from "./brain-index-scan.js";
import { rebuildLinks } from "./brain-links.js";
import type { BrainManager, BrainRow } from "./brains.js";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { now } from "./paths.js";
import type { ProjectManager } from "./projects.js";
import { type Condition, inList, whereClause } from "./sql.js";

/** A search reindexes a brain first when its index is older than this. */
export const INDEX_MAX_AGE_MS = 60_000;
export const DEFAULT_SEARCH_LIMIT = 20;
/** Longer search queries are rejected (mirrors the contract's `q` max). */
export const MAX_QUERY_LENGTH = 1000;

export interface ReindexResult {
	brain: string;
	/** New or changed files written to the index. */
	indexed: number;
	/** Index rows dropped because their file is gone (or now skipped). */
	removed: number;
	/** Unreadable entries and files over 1 MiB. */
	skipped: number;
	/** The brain's directory does not exist (all-brains reindex only; nothing changed). */
	missing: boolean;
}

export interface BrainSearch {
	query: string;
	brain?: string | undefined;
	/** Limit to this project's brain section (and its brain). */
	project?: string | undefined;
	/** Limit to `shared/`. */
	shared?: boolean | undefined;
	limit?: number | undefined;
}

export interface BrainHit {
	brain: string;
	rel_path: string;
	abs_path: string;
	title: string;
	snippet: string;
}

interface StoredDoc {
	id: number;
	rel_path: string;
	mtime_ms: number;
	size: number;
}

/** Full-text index over brain markdown, refreshed by mtime and size scans. */
export class BrainIndexManager {
	constructor(
		private readonly db: Db,
		private readonly brains: BrainManager,
		private readonly projects: ProjectManager,
	) {}

	/** Rescans one brain's working tree; a missing directory is not_found. */
	reindex(name: string): ReindexResult {
		const brain = this.brains.row(name);
		assertDirectory(brain);
		return this.reindexRow(brain);
	}

	/** Rescans every brain; one whose directory is missing is reported, not fatal. */
	reindexAll(): ReindexResult[] {
		return this.allBrains().map((brain) =>
			isDirectory(brain.path)
				? this.reindexRow(brain)
				: {
						brain: brain.name,
						indexed: 0,
						removed: 0,
						skipped: 0,
						missing: true,
					},
		);
	}

	/** Reindexes the brain when its index is older than `INDEX_MAX_AGE_MS`. */
	ensureFresh(name: string): void {
		const brain = this.brains.row(name);
		assertDirectory(brain);
		this.refreshIfStale(brain);
	}

	/** Ranked hits; reindexes targeted brains whose index is stale first. */
	search(input: BrainSearch): BrainHit[] {
		const match = ftsQuery(input.query);
		const { brains, prefix } = this.scope(input);
		if (brains.length === 0) return [];
		for (const brain of brains) {
			assertDirectory(brain);
			this.refreshIfStale(brain);
		}
		const where: Condition[] = [
			{ sql: "brain_doc_fts MATCH ?", params: [match] },
			inList(
				"d.brain_id",
				brains.map((b) => b.id),
			),
		];
		if (prefix !== null) {
			where.push({
				sql: "substr(d.rel_path, 1, length(?)) = ?",
				params: [prefix, prefix],
			});
		}
		const clause = whereClause(where);
		const rows = this.db
			.prepare(
				`SELECT b.name AS brain, b.path AS brain_path, d.rel_path, d.title,
					snippet(brain_doc_fts, -1, '«', '»', '…', 12) AS snippet
				 FROM brain_doc_fts
				 JOIN brain_doc d ON d.id = brain_doc_fts.rowid
				 JOIN brain b ON b.id = d.brain_id
				 ${clause.sql}
				 ORDER BY bm25(brain_doc_fts, 5.0, 1.0), d.rel_path
				 LIMIT ?`,
			)
			.all(...clause.params, input.limit ?? DEFAULT_SEARCH_LIMIT) as (Omit<
			BrainHit,
			"abs_path"
		> & { brain_path: string })[];
		return rows.map(({ brain_path, ...hit }) => ({
			brain: hit.brain,
			rel_path: hit.rel_path,
			abs_path: join(brain_path, hit.rel_path),
			title: hit.title,
			snippet: hit.snippet,
		}));
	}

	/** The brains to search and the rel_path prefix to keep (null: all). */
	private scope(input: BrainSearch): {
		brains: BrainRow[];
		prefix: string | null;
	} {
		if (input.project !== undefined && input.shared) {
			throw new UrukError(
				"invalid_argument",
				"project and shared are mutually exclusive",
			);
		}
		if (input.project !== undefined) {
			const project = this.projects.get(input.project);
			if (project.brain === null || project.brain_section === null) {
				throw new UrukError(
					"invalid_argument",
					`project ${project.key} has no brain`,
				);
			}
			if (input.brain !== undefined && input.brain !== project.brain) {
				throw new UrukError(
					"invalid_argument",
					`project ${project.key} uses brain ${project.brain}, not ${input.brain}`,
				);
			}
			return {
				brains: [this.brains.row(project.brain)],
				prefix: `${project.brain_section}/`,
			};
		}
		// Searching every brain skips those whose directory is missing.
		const brains =
			input.brain === undefined
				? this.allBrains().filter((b) => isDirectory(b.path))
				: [this.brains.row(input.brain)];
		return { brains, prefix: input.shared ? "shared/" : null };
	}

	private refreshIfStale(brain: BrainRow): void {
		const cutoff = Date.now() - INDEX_MAX_AGE_MS;
		if (brain.indexed_at === null || Date.parse(brain.indexed_at) < cutoff) {
			this.reindexRow(brain);
		}
	}

	private allBrains(): BrainRow[] {
		return this.brains.list().map((b) => this.brains.row(b.name));
	}

	private reindexRow(brain: BrainRow): ReindexResult {
		const scan = scanMarkdown(brain.path);
		const stored = new Map(
			(
				this.db
					.prepare(
						"SELECT id, rel_path, mtime_ms, size FROM brain_doc WHERE brain_id = ?",
					)
					.all(brain.id) as StoredDoc[]
			).map((doc) => [doc.rel_path, doc]),
		);
		const changed: (ScannedFile & { body: string })[] = [];
		let skipped = scan.skipped;
		const seen = new Set<string>();
		for (const file of scan.files) {
			const doc = stored.get(file.rel_path);
			if (doc?.mtime_ms === file.mtime_ms && doc.size === file.size) {
				seen.add(file.rel_path);
				continue;
			}
			const body = readDoc(join(brain.path, file.rel_path));
			if (body === null) {
				skipped++;
				continue;
			}
			seen.add(file.rel_path);
			changed.push({ ...file, body });
		}
		const gone = [...stored.values()].filter((doc) => !seen.has(doc.rel_path));
		const upsert = this.db.prepare(
			`INSERT INTO brain_doc (brain_id, rel_path, title, mtime_ms, size, body) VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (brain_id, rel_path) DO UPDATE SET
				title = excluded.title, mtime_ms = excluded.mtime_ms, size = excluded.size, body = excluded.body`,
		);
		const remove = this.db.prepare("DELETE FROM brain_doc WHERE id = ?");
		this.db.transaction(() => {
			for (const doc of changed) {
				upsert.run(
					brain.id,
					doc.rel_path,
					docTitle(doc.rel_path, doc.body),
					doc.mtime_ms,
					doc.size,
					doc.body,
				);
			}
			for (const doc of gone) remove.run(doc.id);
			rebuildLinks(this.db, brain.id);
			this.db
				.prepare("UPDATE brain SET indexed_at = ? WHERE id = ?")
				.run(now(), brain.id);
		})();
		return {
			brain: brain.name,
			indexed: changed.length,
			removed: gone.length,
			skipped,
			missing: false,
		};
	}
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw err;
	}
}

function assertDirectory(brain: BrainRow): void {
	if (!isDirectory(brain.path)) {
		throw new UrukError(
			"not_found",
			`brain ${brain.name} directory ${brain.path} does not exist`,
		);
	}
}

/**
 * The user's text as a safe FTS5 query: each whitespace-separated term becomes
 * a quoted string (so FTS syntax is literal; control characters split terms), ANDed; a trailing `*` on a term
 * keeps prefix matching.
 */
export function ftsQuery(text: string): string {
	if (text.length > MAX_QUERY_LENGTH) {
		throw new UrukError(
			"invalid_argument",
			`search query is longer than ${MAX_QUERY_LENGTH} characters`,
		);
	}
	const terms = text
		// FTS5 rejects control characters (NUL included) even inside quotes.
		.replace(/\p{Cc}/gu, " ")
		.split(/\s+/)
		.map((term) => {
			const prefix = term.endsWith("*");
			const word = term.replace(/\*+$/, "");
			return /[\p{L}\p{N}]/u.test(word)
				? `"${word.replaceAll('"', '""')}"${prefix ? "*" : ""}`
				: "";
		})
		.filter((term) => term !== "");
	if (terms.length === 0) {
		throw new UrukError(
			"invalid_argument",
			"search query needs at least one word",
		);
	}
	return terms.join(" ");
}
