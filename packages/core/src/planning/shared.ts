import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { PlanStatus } from "../model.js";

/** Columns shared by stored features and roadmaps. Internal ids — never serialize. */
export interface PlanRow {
	id: number;
	seq: number;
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

export type PlanPrefix = "F" | "R";

/** Internal id of `F-12` / `R-3` (prefix case-insensitive), or undefined. Internal ids — never serialize. */
export function findPlanId(
	db: Db,
	table: "feature" | "roadmap",
	prefix: PlanPrefix,
	ref: string,
): number | undefined {
	const match = new RegExp(`^${prefix}-(\\d+)$`, "i").exec(ref);
	if (!match) return undefined;
	const row = db
		.prepare(`SELECT id FROM ${table} WHERE seq = ?`)
		.get(Number(match[1])) as { id: number } | undefined;
	return row?.id;
}

/** The next global seq for `table`. Call inside the inserting transaction. */
export function nextPlanSeq(db: Db, table: "feature" | "roadmap"): number {
	const row = db
		.prepare(`SELECT coalesce(max(seq), 0) + 1 AS seq FROM ${table}`)
		.get() as { seq: number };
	return row.seq;
}

export function toPlanItem(row: PlanRow, prefix: PlanPrefix): PlanItem {
	return {
		id: `${prefix}-${row.seq}`,
		title: row.title,
		body: row.body,
		status: row.status,
		rank: row.rank,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

export function requirePlanTitle(title: string): string {
	if (title.trim().length === 0) {
		throw new UrukError("invalid_argument", "title must not be empty");
	}
	return title;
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
