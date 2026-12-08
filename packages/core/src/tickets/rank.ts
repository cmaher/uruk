import type { Db } from "../db.js";
import { type RankScope, rankNextTo } from "../rank.js";
import type { TicketRow } from "./types.js";

/** Tickets are siblings when they share `parent_id` (top-level: across all projects). */
export const TICKET_RANK_SCOPE: RankScope = {
	table: "ticket",
	parentColumn: "parent_id",
};

/** Moves `item` directly before or after its sibling `anchor`; returns the new rank. */
export function rankTicket(
	db: Db,
	item: TicketRow,
	anchor: TicketRow,
	before: boolean,
): string {
	const toRanked = (row: TicketRow) => ({
		id: row.id,
		parent: row.parent_id,
		rank: row.rank,
	});
	return rankNextTo(
		db,
		TICKET_RANK_SCOPE,
		toRanked(item),
		toRanked(anchor),
		before,
	);
}
