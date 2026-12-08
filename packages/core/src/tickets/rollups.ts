import type { EdgeKind, TicketStatus } from "../model.js";
import type { TicketListItem } from "./types.js";

export const CLOSED: TicketStatus = "closed";
export const BLOCKS: EdgeKind = "blocks";

/**
 * `blocked(id)`: every ticket downstream of an unclosed ticket along `blocks`
 * edges, i.e. every ticket with at least one unclosed transitive blocker.
 */
export const BLOCKED_CTE = `blocked(id) AS (
	SELECT e.target_id FROM edge e JOIN ticket b ON b.id = e.source_id
	WHERE e.kind = '${BLOCKS}' AND b.status != '${CLOSED}'
	UNION
	SELECT e.target_id FROM blocked JOIN edge e ON e.source_id = blocked.id AND e.kind = '${BLOCKS}'
)`;

/** SQL for the external ID of the ticket aliased `alias`. */
export function externalIdSql(alias: string): string {
	return `(SELECT key FROM project WHERE id = ${alias}.project_id) || '-' || ${alias}.seq`;
}

/**
 * Columns of a client-facing ticket plus its rollups, over `ticket t`.
 * Needs `blocked` in the WITH clause; `internal_id` is dropped by `toTicket`.
 */
export const TICKET_SELECT = `SELECT
	t.id AS internal_id,
	${externalIdSql("t")} AS id,
	(SELECT key FROM project WHERE id = t.project_id) AS project,
	(SELECT name FROM repo WHERE id = t.repo_id) AS repo,
	(SELECT 'F-' || seq FROM feature WHERE id = t.feature_id) AS feature,
	(SELECT ${externalIdSql("pt")} FROM ticket pt WHERE pt.id = t.parent_id) AS parent,
	t.type, t.status, t.priority, t.rank, t.title, t.body, t.branch, t.created_at, t.updated_at,
	(SELECT count(*) FROM ticket c WHERE c.parent_id = t.id) AS children_total,
	(SELECT count(*) FROM ticket c WHERE c.parent_id = t.id AND c.status = '${CLOSED}') AS children_closed,
	t.id IN (SELECT id FROM blocked) AS blocked`;

export interface TicketQueryRow extends Omit<TicketListItem, "blocked"> {
	internal_id: number;
	blocked: 0 | 1;
}

export function toTicket(row: TicketQueryRow): TicketListItem {
	const { internal_id: _, blocked, depth, ...rest } = row;
	const ticket: TicketListItem = { ...rest, blocked: blocked === 1 };
	if (depth !== undefined && depth !== null) ticket.depth = depth;
	return ticket;
}
