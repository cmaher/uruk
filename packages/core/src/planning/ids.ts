import { formatPlanRef, type PlanPrefix, parsePlanRef } from "@uruk/contract";
import type { Db } from "../db.js";
import { type ErrorCode, UrukError } from "../errors.js";
import { now } from "../paths.js";
import type { RankScope } from "../rank.js";

/** A kind numbered per project: its table (also its `plan_seq.kind`) and ID prefix. Retired IDs are in `<table>_alias`. */
export interface IdScope {
	table: "feature" | "roadmap" | "idea";
	prefix: PlanPrefix;
}

/** A plan item kind, ranked among the rows sharing its `parentColumn`. */
export interface PlanScope extends IdScope, RankScope {
	table: "feature" | "roadmap";
	parentColumn: "roadmap_id" | "parent_id";
}

export const FEATURE_SCOPE: PlanScope = {
	table: "feature",
	parentColumn: "roadmap_id",
	prefix: "F",
};

export const ROADMAP_SCOPE: PlanScope = {
	table: "roadmap",
	parentColumn: "parent_id",
	prefix: "R",
};

export const IDEA_SCOPE: IdScope = { table: "idea", prefix: "I" };

const SCOPES = [FEATURE_SCOPE, ROADMAP_SCOPE, IDEA_SCOPE] as const;
/** The general sequence's `plan_seq.scope`; a project's is its key. */
const GENERAL = "";

interface ProjectKeyRow {
	id: number;
	key: string;
}

/** SQL for the external ID of the plan item aliased `alias`. */
export function planExternalIdSql(scope: IdScope, alias: string): string {
	return `ifnull((SELECT key FROM project WHERE id = ${alias}.project_id) || '-${scope.prefix}', '${scope.prefix}-') || ${alias}.seq`;
}

/**
 * Internal id of `mcraft-F1` / `F-93`, live or retired, ignoring case; throws
 * `code` when missing. Internal ids — never serialize.
 */
export function planId(
	db: Db,
	scope: IdScope,
	text: string,
	code: ErrorCode,
): number {
	const ref = parsePlanRef(scope.prefix, text);
	const row =
		ref &&
		((db
			.prepare(
				`SELECT i.id FROM ${scope.table} i LEFT JOIN project p ON p.id = i.project_id
				 WHERE p.key IS ? AND i.seq = ?`,
			)
			.get(ref.project, ref.seq) ??
			db
				.prepare(
					`SELECT item_id AS id FROM ${scope.table}_alias WHERE alias = ?`,
				)
				.get(formatPlanRef(scope.prefix, ref))) as { id: number } | undefined);
	if (!row) throw new UrukError(code, `${scope.table} ${text} not found`);
	return row.id;
}

/** Takes the next number for `project` (a key; null: general). Numbers are never reissued. */
export function allocatePlanSeq(
	db: Db,
	scope: IdScope,
	project: string | null,
): number {
	const { seq } = db
		.prepare(
			`INSERT INTO plan_seq (scope, kind, next) VALUES (?, ?, 2)
			 ON CONFLICT (scope, kind) DO UPDATE SET next = next + 1 RETURNING next - 1 AS seq`,
		)
		.get(project ?? GENERAL, scope.table) as { seq: number };
	return seq;
}

/** Records `alias` (canonical) as a retired ID; naming a different item already is an invariant violation. */
export function insertPlanAlias(
	db: Db,
	scope: IdScope,
	alias: string,
	itemId: number,
): void {
	const { item_id } = db
		.prepare(
			`INSERT INTO ${scope.table}_alias (alias, item_id) VALUES (?, ?)
			 ON CONFLICT (alias) DO UPDATE SET alias = alias RETURNING item_id`,
		)
		.get(alias, itemId) as { item_id: number };
	if (item_id !== itemId) {
		throw new UrukError(
			"internal",
			`alias ${alias} already names a different ${scope.table}`,
		);
	}
}

/**
 * Features, roadmaps and ideas of a project about to be renamed to `newKey`: their
 * current IDs become aliases and the new key's counters continue past both keys'.
 */
export function renamePlanItems(
	db: Db,
	project: ProjectKeyRow,
	newKey: string,
): void {
	for (const scope of SCOPES) {
		for (const { id, seq } of projectItems(db, scope, project.id)) {
			const old = formatPlanRef(scope.prefix, { project: project.key, seq });
			insertPlanAlias(db, scope, old, id);
		}
	}
	db.prepare(
		`INSERT INTO plan_seq (scope, kind, next) SELECT ?, kind, next FROM plan_seq WHERE scope = ?
		 ON CONFLICT (scope, kind) DO UPDATE SET next = max(next, excluded.next)`,
	).run(newKey, project.key);
}

/**
 * IDs issued under `key` that project `selfId` taking the key would give to
 * another item: aliases of items elsewhere, and numbers a deleted project used.
 */
export function retiredPlanIds(
	db: Db,
	key: string,
	selfId: number | null,
): string[] {
	return SCOPES.flatMap((scope) => {
		const { table, prefix } = scope;
		const rows = db
			.prepare(
				`SELECT a.alias AS id FROM ${table}_alias a JOIN ${table} i ON i.id = a.item_id
				 WHERE a.alias GLOB @key || '-${prefix}[0-9]*'
				   AND (@self IS NULL OR i.project_id IS NOT @self OR a.alias <> @key || '-${prefix}' || i.seq)
				 UNION
				 SELECT @key || '-${prefix}' || i.seq FROM ${table} i
				 JOIN plan_seq s ON s.scope = @key AND s.kind = '${table}' AND i.seq < s.next
				 WHERE i.project_id = @self AND NOT EXISTS (SELECT 1 FROM ${table}_alias a
				   WHERE a.alias = @key || '-${prefix}' || i.seq AND a.item_id = i.id)`,
			)
			.all({ key, self: selfId }) as { id: string }[];
		return rows.map((row) => row.id);
	});
}

/** What deleting a project does to its plan items. */
export interface PlanRelease {
	/** Items that become general. */
	features: number;
	roadmaps: number;
	ideas: number;
	/** `<key>-F<n>` / `<key>-R<n>` / `<key>-I<n>` aliases removed. */
	aliases: number;
}

/** Counts what `releasePlanItems` would change. */
export function previewPlanRelease(
	db: Db,
	project: ProjectKeyRow,
): PlanRelease {
	const aliases = SCOPES.map(
		(scope) =>
			(
				db
					.prepare(
						`SELECT count(*) AS n FROM ${scope.table}_alias WHERE alias GLOB ?`,
					)
					.get(aliasGlob(scope, project.key)) as { n: number }
			).n,
	);
	return {
		features: projectItems(db, FEATURE_SCOPE, project.id).length,
		roadmaps: projectItems(db, ROADMAP_SCOPE, project.id).length,
		ideas: projectItems(db, IDEA_SCOPE, project.id).length,
		aliases: aliases.reduce((sum, n) => sum + n, 0),
	};
}

/**
 * Makes a project's features, roadmaps and ideas general, with new general IDs in
 * old-number order, and removes the aliases that would keep its key retired.
 * Their other aliases keep resolving.
 */
export function releasePlanItems(db: Db, project: ProjectKeyRow): void {
	const at = now();
	for (const scope of SCOPES) {
		const release = db.prepare(
			`UPDATE ${scope.table} SET project_id = NULL, seq = ?, updated_at = ? WHERE id = ?`,
		);
		for (const { id } of projectItems(db, scope, project.id)) {
			release.run(allocatePlanSeq(db, scope, null), at, id);
		}
		db.prepare(`DELETE FROM ${scope.table}_alias WHERE alias GLOB ?`).run(
			aliasGlob(scope, project.key),
		);
	}
}

/** Matches exactly the key's own aliases: keys have no glob characters and no capitals. */
function aliasGlob(scope: IdScope, key: string): string {
	return `${key}-${scope.prefix}[0-9]*`;
}

function projectItems(
	db: Db,
	scope: IdScope,
	projectId: number,
): { id: number; seq: number }[] {
	return db
		.prepare(
			`SELECT id, seq FROM ${scope.table} WHERE project_id = ? ORDER BY seq`,
		)
		.all(projectId) as { id: number; seq: number }[];
}
