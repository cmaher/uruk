import type { Db } from "./db.js";

/** A filter: an SQL condition and its parameters. */
export interface Condition {
	sql: string;
	params: unknown[];
}

/** `column IN (?, ...)` over `values`. */
export function inList(column: string, values: readonly unknown[]): Condition {
	return {
		sql: `${column} IN (${values.map(() => "?").join(", ")})`,
		params: [...values],
	};
}

/** A `WHERE` clause ANDing every condition (empty when there are none), and its parameters. */
export function whereClause(where: Condition[]): Condition {
	return {
		sql: where.length
			? `WHERE ${where.map((c) => `(${c.sql})`).join(" AND ")}`
			: "",
		params: where.flatMap((c) => c.params),
	};
}

/**
 * `id` and its ancestors along `parent_id`, nearest first. Internal ids — never serialize.
 */
export function ancestorIds(
	db: Db,
	table: "ticket" | "roadmap",
	id: number,
): number[] {
	const rows = db
		.prepare(
			`WITH RECURSIVE up(id) AS (
				SELECT ? UNION SELECT r.parent_id FROM ${table} r JOIN up ON r.id = up.id
			 ) SELECT id FROM up WHERE id IS NOT NULL`,
		)
		.all(id) as { id: number }[];
	return rows.map((row) => row.id);
}
