import type { Db } from "./db.js";
import type { TicketStatus } from "./model.js";
import type { TicketManager } from "./tickets/manager.js";
import { selectTickets } from "./tickets/queries.js";
import type { Ticket } from "./tickets/types.js";

const OPEN: TicketStatus = "open";

/** What can be worked on next under a parent (replaces ur's `dispatchable`). */
export class ReadyManager {
	constructor(
		private readonly db: Db,
		private readonly tickets: TicketManager,
	) {}

	/** Open descendants of `parentRef` with no unclosed blocker, by priority then rank. */
	ready(parentRef: string): Ticket[] {
		const parentId = this.tickets.resolve(parentRef);
		return selectTickets(this.db, [
			{
				sql: `t.id IN (WITH RECURSIVE down(id) AS (
					SELECT id FROM ticket WHERE parent_id = ?
					UNION
					SELECT c.id FROM ticket c JOIN down ON c.parent_id = down.id
				) SELECT id FROM down)`,
				params: [parentId],
			},
			{ sql: "t.status = ?", params: [OPEN] },
			{ sql: "t.id NOT IN (SELECT id FROM blocked)", params: [] },
		]);
	}
}
