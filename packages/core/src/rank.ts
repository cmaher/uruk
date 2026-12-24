import { generateKeyBetween } from "fractional-indexing";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { now } from "./paths.js";

/** Place an item directly before or after a sibling (an external ref). */
export type RankTarget = { before: string } | { after: string };

/**
 * A ranked table and the column whose equal values make rows siblings; with
 * no `parentColumn` every row is a sibling of every other.
 */
export interface RankScope {
	table: "ticket" | "feature" | "roadmap" | "view" | "queue_item";
	parentColumn: "parent_id" | "roadmap_id" | "queue" | null;
}

/** The sibling column as SQL: `NULL` (one flat list) without a parent column. */
function parentSql(scope: RankScope): string {
	return scope.parentColumn ?? "NULL";
}

/** A rank after every sibling under `parent` other than `excludeId`. */
export function appendRank(
	db: Db,
	scope: RankScope,
	parent: number | string | null,
	excludeId: number | null = null,
): string {
	const row = db
		.prepare(
			`SELECT max(rank) AS rank FROM ${scope.table} WHERE ${parentSql(scope)} IS ? AND id IS NOT ?`,
		)
		.get(parent, excludeId) as { rank: string | null };
	return generateKeyBetween(row.rank, null);
}

/**
 * Re-ranks the row `itemId` to sit directly before or after the target, which
 * must be a different sibling (`invalid_argument` otherwise). `resolve` maps
 * the target's ref to an internal id. Returns `itemId`.
 */
export function rankNextTo(
	db: Db,
	scope: RankScope,
	itemId: number,
	target: RankTarget,
	resolve: (ref: string) => number,
): number {
	const { table } = scope;
	const parentColumn = parentSql(scope);
	const before = "before" in target;
	const row = (id: number) =>
		db
			.prepare(
				`SELECT id, ${parentColumn} AS parent, rank FROM ${table} WHERE id = ?`,
			)
			.get(id) as { id: number; parent: number | string | null; rank: string };
	const item = row(itemId);
	const anchor = row(resolve(before ? target.before : target.after));
	if (anchor.id === item.id) {
		throw new UrukError(
			"invalid_argument",
			"cannot rank an item next to itself",
		);
	}
	if (anchor.parent !== item.parent) {
		throw new UrukError(
			"invalid_argument",
			"rank anchor must be a sibling of the item",
		);
	}
	db.transaction(() => {
		const neighbour = db
			.prepare(
				`SELECT ${before ? "max" : "min"}(rank) AS rank FROM ${table}
				 WHERE ${parentColumn} IS ? AND id != ? AND rank ${before ? "<" : ">"} ?`,
			)
			.get(item.parent, item.id, anchor.rank) as { rank: string | null };
		const rank = before
			? generateKeyBetween(neighbour.rank, anchor.rank)
			: generateKeyBetween(anchor.rank, neighbour.rank);
		db.prepare(`UPDATE ${table} SET rank = ?, updated_at = ? WHERE id = ?`).run(
			rank,
			now(),
			item.id,
		);
	})();
	return itemId;
}
