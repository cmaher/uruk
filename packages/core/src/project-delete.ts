import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { now } from "./paths.js";
import { aliasGlob, PLAN_SCOPES, releasePlanItems } from "./planning/ids.js";
import type { ProjectRow } from "./projects.js";
import { appendRank } from "./rank.js";

/** What deleting a project removes (or, for `unparented`, `features`, `roadmaps` and `ideas`, detaches). */
export interface ProjectDeletion {
	key: string;
	tickets: number;
	/** Links and blocks touching its tickets, including ones from other projects. */
	edges: number;
	activities: number;
	meta: number;
	/** Old IDs of its tickets, and `<key>-<n>`, `<key>-F<n>`, `<key>-R<n>` and `<key>-I<n>` IDs of items moved elsewhere. */
	aliases: number;
	repos: number;
	/** Tickets in other projects whose parent was deleted; they become top-level. */
	unparented: number;
	/** Its features, roadmaps and ideas; they become general. */
	features: number;
	roadmaps: number;
	ideas: number;
}

const OWN = "SELECT id FROM ticket WHERE project_id = ?";

/** Counts what `deleteProject` would remove; refuses an active project. */
export function previewDeletion(db: Db, project: ProjectRow): ProjectDeletion {
	assertArchived(project);
	const count = (sql: string, ...params: unknown[]) =>
		(
			db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params) as {
				n: number;
			}
		).n;
	const id = project.id;
	const planAliases = PLAN_SCOPES.map((scope) =>
		count(
			`${scope.table}_alias WHERE alias GLOB ?`,
			aliasGlob(scope, project.key),
		),
	);
	return {
		key: project.key,
		tickets: count("ticket WHERE project_id = ?", id),
		edges: count(
			`edge WHERE source_id IN (${OWN}) OR target_id IN (${OWN})`,
			id,
			id,
		),
		activities: count(`activity WHERE ticket_id IN (${OWN})`, id),
		meta: count(`meta WHERE ticket_id IN (${OWN})`, id),
		aliases:
			count(`ticket_alias WHERE ticket_id IN (${OWN})`, id) +
			keyAliases(db, project).length +
			planAliases.reduce((sum, n) => sum + n, 0),
		repos: count("repo WHERE project_id = ?", id),
		unparented: foreignChildren(db, id).length,
		features: count("feature WHERE project_id = ?", id),
		roadmaps: count("roadmap WHERE project_id = ?", id),
		ideas: count("idea WHERE project_id = ?", id),
	};
}

/**
 * Deletes an archived project and everything it owns in one transaction:
 * tickets with their edges (both directions), activities, meta and aliases,
 * plus `<key>-<n>` aliases (so the key can be reused) and its repo rows.
 * Children in other projects are kept, moved to the top level and get an
 * activity naming the deleted parent. Its features, roadmaps and ideas
 * become general (`releasePlanItems`). Brains, views and files on disk are untouched.
 */
export function deleteProject(db: Db, project: ProjectRow): ProjectDeletion {
	return db.transaction(() => {
		const counts = previewDeletion(db, project);
		const id = project.id;
		const at = now();
		const scope = { table: "ticket", parentColumn: "parent_id" } as const;
		const detach = db.prepare(
			"UPDATE ticket SET parent_id = NULL, rank = ?, updated_at = ? WHERE id = ?",
		);
		const note = db.prepare(
			"INSERT INTO activity (ticket_id, timestamp, author, message) VALUES (?, ?, 'uruk', ?)",
		);
		for (const child of foreignChildren(db, id)) {
			detach.run(appendRank(db, scope, null, child.id), at, child.id);
			note.run(
				child.id,
				at,
				`parent ${project.key}-${child.parentSeq} removed: project ${project.key} was deleted`,
			);
		}
		const removeAlias = db.prepare("DELETE FROM ticket_alias WHERE alias = ?");
		for (const alias of keyAliases(db, project)) removeAlias.run(alias);
		db.prepare(
			`DELETE FROM edge WHERE source_id IN (${OWN}) OR target_id IN (${OWN})`,
		).run(id, id);
		for (const table of ["activity", "meta", "ticket_alias"]) {
			db.prepare(`DELETE FROM ${table} WHERE ticket_id IN (${OWN})`).run(id);
		}
		db.prepare("DELETE FROM ticket WHERE project_id = ?").run(id);
		releasePlanItems(db, project);
		db.prepare("DELETE FROM repo WHERE project_id = ?").run(id);
		db.prepare("DELETE FROM project WHERE id = ?").run(id);
		return counts;
	})();
}

function assertArchived(project: ProjectRow): void {
	if (project.archived_at === null) {
		throw new UrukError(
			"invalid_argument",
			`project ${project.key} is active; archive it first`,
		);
	}
}

/** Tickets in other projects whose parent is in project `id`, with that parent's seq. */
function foreignChildren(
	db: Db,
	id: number,
): { id: number; parentSeq: number }[] {
	return db
		.prepare(
			`SELECT c.id, p.seq AS parentSeq FROM ticket c JOIN ticket p ON p.id = c.parent_id
			 WHERE p.project_id = ? AND c.project_id != ? ORDER BY c.rank, c.id`,
		)
		.all(id, id) as { id: number; parentSeq: number }[];
}

/**
 * Canonical `<key>-<n>` aliases naming tickets outside the project (moved
 * away); left in place they would keep the key retired.
 */
function keyAliases(db: Db, project: ProjectRow): string[] {
	const prefix = `${project.key}-`;
	const rows = db
		.prepare(
			`SELECT a.alias FROM ticket_alias a JOIN ticket t ON t.id = a.ticket_id
			 WHERE substr(a.alias, 1, ?) = ? AND t.project_id != ?`,
		)
		.all(prefix.length, prefix, project.id) as { alias: string }[];
	return rows
		.map((row) => row.alias)
		.filter((alias) => /^[1-9]\d*$/.test(alias.slice(prefix.length)));
}
