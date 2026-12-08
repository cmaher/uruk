import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { EdgeKind } from "../model.js";
import {
	BLOCKED_CTE,
	externalIdSql,
	TICKET_SELECT,
	type TicketQueryRow,
	toTicket,
} from "./rollups.js";
import type {
	Activity,
	EdgeDirection,
	TicketEdge,
	TicketListItem,
} from "./types.js";

/** A filter on `ticket t`: an SQL condition and its parameters. */
export interface Condition {
	sql: string;
	params: unknown[];
}

/** Tickets matching every condition, ordered by priority then rank. */
export function selectTickets(db: Db, where: Condition[]): TicketListItem[] {
	const clause = where.length
		? `WHERE ${where.map((c) => `(${c.sql})`).join(" AND ")}`
		: "";
	const rows = db
		.prepare(
			`WITH RECURSIVE ${BLOCKED_CTE}
			 ${TICKET_SELECT} FROM ticket t ${clause}
			 ORDER BY t.priority, t.rank, t.id`,
		)
		.all(...where.flatMap((c) => c.params)) as TicketQueryRow[];
	return rows.map(toTicket);
}

/**
 * `rootId` and all its descendants matching the conditions, depth-first with
 * siblings by rank. A filtered-out ticket's descendants are still listed.
 */
export function selectTree(
	db: Db,
	rootId: number,
	where: Condition[],
): TicketListItem[] {
	const clause = where.length
		? `WHERE ${where.map((c) => `(${c.sql})`).join(" AND ")}`
		: "";
	// Ranks use only [0-9A-Za-z], all of which sort after '/', so ordering by
	// the joined path walks the tree depth-first.
	const rows = db
		.prepare(
			`WITH RECURSIVE ${BLOCKED_CTE},
			 tree(id, depth, path) AS (
				SELECT id, 0, rank FROM ticket WHERE id = ?
				UNION ALL
				SELECT c.id, tree.depth + 1, tree.path || '/' || c.rank
				FROM ticket c JOIN tree ON c.parent_id = tree.id
			 )
			 ${TICKET_SELECT}, tree.depth AS depth
			 FROM tree JOIN ticket t ON t.id = tree.id ${clause}
			 ORDER BY tree.path, t.id`,
		)
		.all(rootId, ...where.flatMap((c) => c.params)) as TicketQueryRow[];
	return rows.map(toTicket);
}

/** Internal IDs of `id`'s ancestors, nearest first. Internal ids — never serialize. */
export function ancestorIds(db: Db, id: number): number[] {
	const rows = db
		.prepare(
			`WITH RECURSIVE up(id) AS (
				SELECT parent_id FROM ticket WHERE id = ?
				UNION
				SELECT t.parent_id FROM ticket t JOIN up ON t.id = up.id
			 ) SELECT id FROM up WHERE id IS NOT NULL`,
		)
		.all(id) as { id: number }[];
	return rows.map((row) => row.id);
}

/**
 * Takes the project's next ticket seq and advances the counter. A seq whose ID
 * `<key>-<seq>` is already an alias (an imported ur ID such as `ur-1355`) is
 * skipped, so a live ID never shadows an alias naming another ticket.
 */
export function allocateSeq(db: Db, projectId: number): number {
	const project = db
		.prepare("SELECT key, next_seq FROM project WHERE id = ?")
		.get(projectId) as { key: string; next_seq: number };
	const aliased = db.prepare("SELECT 1 FROM ticket_alias WHERE alias = ?");
	let seq = project.next_seq;
	while (aliased.get(`${project.key}-${seq}`) !== undefined) seq += 1;
	db.prepare("UPDATE project SET next_seq = ? WHERE id = ?").run(
		seq + 1,
		projectId,
	);
	return seq;
}

/**
 * Records `alias` as a retired ID of `ticketId`. Re-recording the same pair is
 * a no-op; an alias already naming a different ticket is an invariant
 * violation (an issued ID must never change meaning) and throws `internal`.
 */
export function insertAlias(db: Db, alias: string, ticketId: number): void {
	const existing = db
		.prepare("SELECT ticket_id FROM ticket_alias WHERE alias = ?")
		.get(alias) as { ticket_id: number } | undefined;
	if (existing === undefined) {
		db.prepare("INSERT INTO ticket_alias (alias, ticket_id) VALUES (?, ?)").run(
			alias,
			ticketId,
		);
	} else if (existing.ticket_id !== ticketId) {
		throw new UrukError(
			"internal",
			`alias ${alias} already names a different ticket`,
		);
	}
}

export function selectMeta(db: Db, id: number): Record<string, string> {
	const rows = db
		.prepare("SELECT key, value FROM meta WHERE ticket_id = ? ORDER BY key")
		.all(id) as { key: string; value: string }[];
	return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

export function selectEdges(db: Db, id: number): TicketEdge[] {
	return db
		.prepare(
			`SELECT e.kind, 'outgoing' AS direction, ${externalIdSql("o")} AS other
			 FROM edge e JOIN ticket o ON o.id = e.target_id WHERE e.source_id = ?
			 UNION ALL
			 SELECT e.kind, 'incoming' AS direction, ${externalIdSql("o")} AS other
			 FROM edge e JOIN ticket o ON o.id = e.source_id WHERE e.target_id = ?
			 ORDER BY 1, 2, 3`,
		)
		.all(id, id) as {
		kind: EdgeKind;
		direction: EdgeDirection;
		other: string;
	}[];
}

/** Activities oldest first, optionally only one author's. */
export function selectActivities(
	db: Db,
	id: number,
	author?: string,
): Activity[] {
	const rows = db
		.prepare(
			`SELECT timestamp, author, message, meta_json FROM activity
			 WHERE ticket_id = ? AND (? IS NULL OR author = ?)
			 ORDER BY timestamp, id`,
		)
		.all(id, author ?? null, author ?? null) as {
		timestamp: string;
		author: string;
		message: string;
		meta_json: string;
	}[];
	return rows.map(({ meta_json, ...rest }) => ({
		...rest,
		meta: JSON.parse(meta_json) as Record<string, string>,
	}));
}
