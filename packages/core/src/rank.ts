import { generateKeyBetween } from "fractional-indexing";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { now } from "./paths.js";

/** Place an item directly before or after a sibling (an external ref). */
export type RankTarget = { before: string } | { after: string };

/** A ranked table and the column whose equal values make rows siblings. */
export interface RankScope {
	table: "ticket" | "feature" | "roadmap";
	parentColumn: "parent_id" | "roadmap_id";
}

/** Internal ids — never serialize. */
export interface RankedRow {
	id: number;
	parent: number | null;
	rank: string;
}

/** The anchor ref and which side of it the item goes. */
export function rankAnchor(target: RankTarget): {
	ref: string;
	before: boolean;
} {
	return "before" in target
		? { ref: target.before, before: true }
		: { ref: target.after, before: false };
}

/** A rank after every sibling under `parent` other than `excludeId`. */
export function appendRank(
	db: Db,
	scope: RankScope,
	parent: number | null,
	excludeId: number | null = null,
): string {
	const row = db
		.prepare(
			`SELECT max(rank) AS rank FROM ${scope.table} WHERE ${scope.parentColumn} IS ? AND id IS NOT ?`,
		)
		.get(parent, excludeId) as { rank: string | null };
	return generateKeyBetween(row.rank, null);
}

/**
 * Re-ranks `item` to sit directly before or after `anchor`, which must be a
 * different sibling (`invalid_argument` otherwise). Returns the new rank.
 */
export function rankNextTo(
	db: Db,
	scope: RankScope,
	item: RankedRow,
	anchor: RankedRow,
	before: boolean,
): string {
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
	const { table, parentColumn } = scope;
	return db.transaction(() => {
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
		return rank;
	})();
}
