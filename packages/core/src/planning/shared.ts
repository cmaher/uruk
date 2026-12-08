import type { Db } from "../db.js";
import { type ErrorCode, UrukError } from "../errors.js";
import { type PlanStatus, parsePlanStatus } from "../model.js";
import { now } from "../paths.js";
import { appendRank, type RankScope } from "../rank.js";

/** Where a plan item kind lives: its table, its sibling column and its ID prefix. */
export interface PlanScope extends RankScope {
	table: "feature" | "roadmap";
	parentColumn: "roadmap_id" | "parent_id";
	prefix: "F" | "R";
}

/** A stored feature or roadmap; `parent` is its `parentColumn`. Internal ids — never serialize. */
export interface PlanRow {
	id: number;
	seq: number;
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
	/** `F-<seq>` or `R-<seq>` */
	id: string;
	title: string;
	body: string;
	status: PlanStatus;
	rank: string;
	created_at: string | null;
	updated_at: string | null;
}

export interface CreatePlanItem {
	title: string;
	body?: string | undefined;
	status?: PlanStatus | undefined;
}

export interface UpdatePlanItem {
	title?: string | undefined;
	body?: string | undefined;
	status?: PlanStatus | undefined;
}

/** Internal id of `F-12` / `R-3` (prefix case-insensitive); throws `code` when missing. Internal ids — never serialize. */
export function planId(
	db: Db,
	scope: PlanScope,
	ref: string,
	code: ErrorCode,
): number {
	const match = new RegExp(`^${scope.prefix}-(\\d+)$`, "i").exec(ref);
	const row = match
		? (db
				.prepare(`SELECT id FROM ${scope.table} WHERE seq = ?`)
				.get(Number(match[1])) as { id: number } | undefined)
		: undefined;
	if (!row) throw new UrukError(code, `${scope.table} ${ref} not found`);
	return row.id;
}

/** Internal ids — never serialize. */
export function planRow(db: Db, scope: PlanScope, id: number): PlanRow {
	const row = db
		.prepare(
			`SELECT *, ${scope.parentColumn} AS parent FROM ${scope.table} WHERE id = ?`,
		)
		.get(id) as PlanRow | undefined;
	if (!row) throw new UrukError("not_found", `${scope.table} not found`);
	return row;
}

/** Rows by rank, optionally only one parent's children and only some statuses (empty or absent: all). */
export function listPlanRows(
	db: Db,
	scope: PlanScope,
	parent: number | null,
	statuses: readonly PlanStatus[] | undefined,
): PlanRow[] {
	const wanted = (statuses ?? []).map(parsePlanStatus);
	const statusSql = wanted.length
		? `status IN (${wanted.map(() => "?").join(", ")})`
		: "1";
	return db
		.prepare(
			`SELECT *, ${scope.parentColumn} AS parent FROM ${scope.table}
			 WHERE (? IS NULL OR ${scope.parentColumn} = ?) AND ${statusSql}
			 ORDER BY rank, id`,
		)
		.all(parent, parent, ...wanted) as PlanRow[];
}

/** Inserts with the next global seq, ranked after its siblings. Returns the internal id. */
export function insertPlanItem(
	db: Db,
	scope: PlanScope,
	parent: number | null,
	input: CreatePlanItem,
): number {
	const title = requireTitle(input.title);
	const status = parsePlanStatus(input.status ?? "backlog");
	return db.transaction(() => {
		const { seq } = db
			.prepare(`SELECT coalesce(max(seq), 0) + 1 AS seq FROM ${scope.table}`)
			.get() as { seq: number };
		const at = now();
		const result = db
			.prepare(
				`INSERT INTO ${scope.table} (seq, ${scope.parentColumn}, title, body, status, rank, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				seq,
				parent,
				title,
				input.body ?? "",
				status,
				appendRank(db, scope, parent),
				at,
				at,
			);
		return Number(result.lastInsertRowid);
	})();
}

/** Applies field edits and the (already validated) parent; a new parent re-appends the rank. */
export function updatePlanItem(
	db: Db,
	scope: PlanScope,
	current: PlanRow,
	parent: number | null,
	input: UpdatePlanItem,
): void {
	const title =
		input.title === undefined ? current.title : requireTitle(input.title);
	const status =
		input.status === undefined ? current.status : parsePlanStatus(input.status);
	db.transaction(() => {
		const rank =
			parent === current.parent
				? current.rank
				: appendRank(db, scope, parent, current.id);
		db.prepare(
			`UPDATE ${scope.table} SET title = ?, body = ?, status = ?, ${scope.parentColumn} = ?,
			  rank = ?, updated_at = ? WHERE id = ?`,
		).run(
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
		id: `${scope.prefix}-${row.seq}`,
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

function requireTitle(title: string): string {
	if (title.trim().length === 0) {
		throw new UrukError("invalid_argument", "title must not be empty");
	}
	return title;
}
