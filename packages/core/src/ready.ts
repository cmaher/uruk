import type { Clock } from "./agents/presence.js";
import type { Db } from "./db.js";
import type { TicketStatus } from "./model.js";
import type { TicketManager } from "./tickets/manager.js";
import { selectTree } from "./tickets/queries.js";
import type { Ticket } from "./tickets/types.js";

const OPEN: TicketStatus = "open";

/** What can be worked on next under a parent (replaces ur's `dispatchable`). */
export class ReadyManager {
	constructor(
		private readonly db: Db,
		private readonly tickets: TicketManager,
		private readonly clock: Clock,
	) {}

	/**
	 * Open descendants of `parentRef` with no unclosed blocker, by priority,
	 * then depth-first tree order (siblings by rank).
	 */
	ready(parentRef: string): Ticket[] {
		const parentId = this.tickets.resolve(parentRef);
		const tree = selectTree(
			this.db,
			parentId,
			[
				{ sql: "t.id != ?", params: [parentId] },
				{ sql: "t.status = ?", params: [OPEN] },
				{ sql: "t.id NOT IN (SELECT id FROM blocked)", params: [] },
			],
			this.clock(),
		);
		// Array.prototype.sort is stable, so tree order survives within a priority.
		return tree
			.sort((a, b) => a.priority - b.priority)
			.map(({ depth: _, ...ticket }) => ticket);
	}
}
