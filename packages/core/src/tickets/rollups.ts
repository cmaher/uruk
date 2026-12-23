import { CLAIM_JSON_SQL, toClaim } from "../agents/presence.js";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { EdgeKind, TicketStatus } from "../model.js";
import { FEATURE_SCOPE, planExternalIdSql } from "../planning/ids.js";
import type { TicketListItem } from "./types.js";

export const CLOSED: TicketStatus = "closed";
export const BLOCKS: EdgeKind = "blocks";

/**
 * `blocked(id)`: tickets with a direct unclosed blocker. Blocking chains stop
 * at closed tickets, so any chain of unclosed blockers ends in a direct one;
 * closing a blocker unblocks its targets even if it was itself blocked.
 */
export const BLOCKED_CTE = `blocked(id) AS (
	SELECT e.target_id FROM edge e JOIN ticket b ON b.id = e.source_id
	WHERE e.kind = '${BLOCKS}' AND b.status != '${CLOSED}'
)`;

/** SQL for the external ID of the ticket aliased `alias`. */
export function externalIdSql(alias: string): string {
	return `(SELECT key FROM project WHERE id = ${alias}.project_id) || '-' || ${alias}.seq`;
}

/** The ref (`gs-1`) and status of internal ticket `ticketId`; not_found when there is none. */
export function ticketRefStatus(
	db: Db,
	ticketId: number,
): { ref: string; status: TicketStatus } {
	const row = db
		.prepare(
			`SELECT ${externalIdSql("t")} AS ref, t.status FROM ticket t WHERE t.id = ?`,
		)
		.get(ticketId) as { ref: string; status: TicketStatus } | undefined;
	if (!row) throw new UrukError("not_found", `ticket ${ticketId} not found`);
	return row;
}

/** The ref of internal ticket `ticketId`; a `conflict` (`<ref> is closed`) when it is closed. */
export function requireOpenTicket(db: Db, ticketId: number): string {
	const { ref, status } = ticketRefStatus(db, ticketId);
	if (status === CLOSED) throw new UrukError("conflict", `${ref} is closed`);
	return ref;
}

/**
 * Columns of a client-facing ticket plus its rollups, over `ticket t`.
 * Needs `blocked` in the WITH clause; `internal_id` is dropped by `toTicket`,
 * which parses `claim`.
 */
export const TICKET_SELECT = `SELECT
	t.id AS internal_id,
	${externalIdSql("t")} AS id,
	(SELECT key FROM project WHERE id = t.project_id) AS project,
	(SELECT name FROM repo WHERE id = t.repo_id) AS repo,
	(SELECT ${planExternalIdSql(FEATURE_SCOPE, "f")} FROM feature f WHERE f.id = t.feature_id) AS feature,
	(SELECT ${externalIdSql("pt")} FROM ticket pt WHERE pt.id = t.parent_id) AS parent,
	t.type, t.status, t.priority, t.rank, t.title, t.body, t.branch, t.created_at, t.updated_at,
	(SELECT count(*) FROM ticket c WHERE c.parent_id = t.id) AS children_total,
	(SELECT count(*) FROM ticket c WHERE c.parent_id = t.id AND c.status = '${CLOSED}') AS children_closed,
	t.id IN (SELECT id FROM blocked) AS blocked,
	${CLAIM_JSON_SQL} AS claim`;

export interface TicketQueryRow
	extends Omit<TicketListItem, "blocked" | "claim"> {
	internal_id: number;
	blocked: 0 | 1;
	claim: string | null;
}

/** The client view of a row; `at` (now) decides whether its claim is stale. */
export function toTicket(row: TicketQueryRow, at: Date): TicketListItem {
	const { internal_id: _, blocked, claim, depth, ...rest } = row;
	const ticket: TicketListItem = {
		...rest,
		blocked: blocked === 1,
		claim: toClaim(claim, at),
	};
	if (depth !== undefined && depth !== null) ticket.depth = depth;
	return ticket;
}
