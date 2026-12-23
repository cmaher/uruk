import { formatPlanRef } from "@uruk/contract";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { type PlanStatus, parsePlanStatus, requireTitle } from "../model.js";
import { now } from "../paths.js";
import type { ProjectManager } from "../projects.js";
import { appendRank } from "../rank.js";
import { type Condition, inList, whereClause } from "../sql.js";
import { allocatePlanSeq, insertPlanAlias, type PlanScope } from "./ids.js";

/** A stored feature or roadmap; `parent` is its `parentColumn`. Internal ids — never serialize. */
export interface PlanRow {
	id: number;
	seq: number;
	project_id: number | null;
	/** Its project's key. */
	project: string | null;
	parent: number | null;
	title: string;
	body: string;
	status: PlanStatus;
	rank: string;
	created_at: string | null;
	updated_at: string | null;
}

/** The client-facing fields shared by features and roadmaps. */
export interface PlanItem {
	/** `<project>-F<seq>` / `<project>-R<seq>`; `F-<seq>` / `R-<seq>` when general. */
	id: string;
	/** Project key, or null for a general item. */
	project: string | null;
	title: string;
	body: string;
	status: PlanStatus;
	rank: string;
	created_at: string | null;
	updated_at: string | null;
}

export interface CreatePlanItem {
	title: string;
	/** `null` = general; absent: the roadmap's or parent's project, else general. */
	project?: string | null | undefined;
	body?: string | undefined;
	status?: PlanStatus | undefined;
}

export interface UpdatePlanItem {
	/** Moves the item (`null` = general): a new ID there, the old one stays an alias. */
	project?: string | null | undefined;
	title?: string | undefined;
	body?: string | undefined;
	status?: PlanStatus | undefined;
}

export interface ListPlanItems {
	/** Only this project's items (a key); not with `general`. */
	project?: string | undefined;
	/** Only general items. */
	general?: boolean | undefined;
	/** Only these statuses; empty or absent means every status. */
	status?: PlanStatus[] | undefined;
}

function selectPlan(scope: PlanScope): string {
	return `SELECT i.*, i.${scope.parentColumn} AS parent, p.key AS project
		FROM ${scope.table} i LEFT JOIN project p ON p.id = i.project_id`;
}

/** Internal ids — never serialize. */
export function planRow(db: Db, scope: PlanScope, id: number): PlanRow {
	const row = db.prepare(`${selectPlan(scope)} WHERE i.id = ?`).get(id) as
		| PlanRow
		| undefined;
	if (!row) throw new UrukError("not_found", `${scope.table} not found`);
	return row;
}

/** Rows by rank matching `query`, optionally only one parent's children. */
export function listPlanRows(
	db: Db,
	projects: ProjectManager,
	scope: PlanScope,
	parent: number | null,
	query: ListPlanItems,
): PlanRow[] {
	const where: Condition[] = [];
	if (parent !== null) {
		where.push({ sql: `i.${scope.parentColumn} = ?`, params: [parent] });
	}
	if (query.project !== undefined) {
		if (query.general) {
			throw new UrukError(
				"invalid_argument",
				"project and general are mutually exclusive",
			);
		}
		const { id } = projects.row(query.project);
		where.push({ sql: "i.project_id = ?", params: [id] });
	} else if (query.general) {
		where.push({ sql: "i.project_id IS NULL", params: [] });
	}
	const statuses = (query.status ?? []).map(parsePlanStatus);
	if (statuses.length) where.push(inList("i.status", statuses));
	const clause = whereClause(where);
	return db
		.prepare(`${selectPlan(scope)} ${clause.sql} ORDER BY i.rank, i.id`)
		.all(...clause.params) as PlanRow[];
}

/**
 * Inserts into `input.project`, else the project of `parent` (a `ROADMAP_SCOPE`
 * row), with the next number there, ranked after its siblings. Returns the internal id.
 */
export function insertPlanItem(
	db: Db,
	projects: ProjectManager,
	scope: PlanScope,
	parent: PlanRow | null,
	input: CreatePlanItem,
): number {
	const title = requireTitle(input.title);
	const status = parsePlanStatus(input.status ?? "backlog");
	const key =
		input.project === undefined ? (parent?.project ?? null) : input.project;
	const projectId = key === null ? null : projects.row(key).id;
	const parentId = parent?.id ?? null;
	return db.transaction(() => {
		const at = now();
		const result = db
			.prepare(
				`INSERT INTO ${scope.table} (project_id, seq, ${scope.parentColumn}, title, body, status, rank, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				projectId,
				allocatePlanSeq(db, scope, key),
				parentId,
				title,
				input.body ?? "",
				status,
				appendRank(db, scope, parentId),
				at,
				at,
			);
		return Number(result.lastInsertRowid);
	})();
}

/**
 * Applies field edits, the project and the (already validated) parent. A new
 * project gives the item the next number there and keeps its old ID as an
 * alias; its contents stay where they are. A new parent re-appends the rank.
 * Naming only the project it is already in changes nothing.
 */
export function updatePlanItem(
	db: Db,
	projects: ProjectManager,
	scope: PlanScope,
	current: PlanRow,
	parent: number | null,
	input: UpdatePlanItem,
): void {
	const title =
		input.title === undefined ? current.title : requireTitle(input.title);
	const status =
		input.status === undefined ? current.status : parsePlanStatus(input.status);
	const key = input.project === undefined ? current.project : input.project;
	const projectId = key === null ? null : projects.row(key).id;
	const moved = projectId !== current.project_id;
	const edited =
		parent !== current.parent ||
		[input.title, input.body, input.status].some((v) => v !== undefined);
	if (input.project !== undefined && !moved && !edited) return;
	db.transaction(() => {
		if (moved) {
			insertPlanAlias(db, scope, toPlanItem(current, scope).id, current.id);
		}
		const seq = moved ? allocatePlanSeq(db, scope, key) : current.seq;
		const rank =
			parent === current.parent
				? current.rank
				: appendRank(db, scope, parent, current.id);
		db.prepare(
			`UPDATE ${scope.table} SET project_id = ?, seq = ?, title = ?, body = ?, status = ?,
			  ${scope.parentColumn} = ?, rank = ?, updated_at = ? WHERE id = ?`,
		).run(
			projectId,
			seq,
			title,
			input.body ?? current.body,
			status,
			parent,
			rank,
			now(),
			current.id,
		);
	})();
}

export function toPlanItem(row: PlanRow, scope: PlanScope): PlanItem {
	return {
		id: formatPlanRef(scope.prefix, row),
		project: row.project,
		title: row.title,
		body: row.body,
		status: row.status,
		rank: row.rank,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

/** `{status: count}` with every status present (zero when absent). */
export function countByStatus<S extends string>(
	statuses: readonly S[],
	rows: { status: string; n: number }[],
): Record<S, number> {
	const counts = Object.fromEntries(statuses.map((s) => [s, 0])) as Record<
		S,
		number
	>;
	for (const row of rows) counts[row.status as S] = row.n;
	return counts;
}
