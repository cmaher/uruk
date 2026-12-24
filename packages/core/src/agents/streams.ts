/**
 * Work streams: the parentless tickets whose subtree has work in flight (a
 * claim, live or stale, or an in_progress / in_review / to_verify ticket), each with its
 * whole subtree, the `blocks` edges inside it and a mermaid flowchart.
 */
import type { Db } from "../db.js";
import type { TicketStatus } from "../model.js";
import type { ProjectManager } from "../projects.js";
import { selectTree } from "../tickets/queries.js";
import { BLOCKS, CLOSED, externalIdSql } from "../tickets/rollups.js";
import type { Ticket } from "../tickets/types.js";
import { streamMermaid } from "./mermaid.js";
import type { Clock, TicketClaim } from "./presence.js";
import type { AgentSession, AgentSessionManager } from "./sessions.js";

/**
 * A stream node's derived state: `stale` is in_progress with no claim or only
 * a stale one; `blocked` is open with an unclosed blocker; `ready` is open and
 * unblocked; `done` is closed.
 */
export const STREAM_STATES = [
	"done",
	"in_progress",
	"in_review",
	"to_verify",
	"ready",
	"blocked",
	"stale",
] as const;
export type StreamState = (typeof STREAM_STATES)[number];

const IN_PROGRESS: TicketStatus = "in_progress";
const IN_REVIEW: TicketStatus = "in_review";
const TO_VERIFY: TicketStatus = "to_verify";

export interface StreamNode {
	id: string;
	title: string;
	status: TicketStatus;
	state: StreamState;
	/** External ID of the parent; null for the root. */
	parent: string | null;
	claim: TicketClaim | null;
}

/** A `blocks` edge, blocker → blocked, both ends in the stream. */
export interface StreamEdge {
	from: string;
	to: string;
}

export interface Stream {
	root: string;
	/** Depth-first, siblings by rank; the root first. */
	nodes: StreamNode[];
	edges: StreamEdge[];
	mermaid: string;
}

export interface Streams {
	streams: Stream[];
	/** Live (not stale) sessions holding nothing. */
	idle: AgentSession[];
}

export interface ListStreams {
	/** Only streams rooted in this project (archived or not) and its sessions. */
	project?: string | undefined;
}

export class StreamManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
		private readonly sessions: AgentSessionManager,
		private readonly clock: Clock,
	) {}

	/** Streams by project key, then root rank; and idle sessions. */
	list(options: ListStreams = {}): Streams {
		const projectId =
			options.project === undefined
				? null
				: this.projects.row(options.project).id;
		const at = this.clock();
		const streams = this.roots(projectId).map((rootId) => {
			const tree = selectTree(this.db, rootId, [], at);
			const nodes = tree.map(toNode);
			const edges = this.edges(rootId);
			const root = nodes[0]?.id ?? "";
			return { root, nodes, edges, mermaid: streamMermaid({ nodes, edges }) };
		});
		const holders = new Set(
			(
				this.db
					.prepare("SELECT DISTINCT session_id FROM ticket_claim")
					.all() as {
					session_id: number;
				}[]
			).map((r) => r.session_id),
		);
		const idle = this.sessions
			.list()
			.filter(
				(s) =>
					!holders.has(s.id) &&
					(options.project === undefined || s.project === options.project),
			);
		return { streams, idle };
	}

	/** Internal IDs of the stream roots: unarchived projects unless `projectId`. */
	private roots(projectId: number | null): number[] {
		const rows = this.db
			.prepare(
				`WITH RECURSIVE active(id) AS (
					SELECT id FROM ticket WHERE status IN (?, ?, ?)
					UNION SELECT ticket_id FROM ticket_claim
				 ),
				 up(id, parent_id) AS (
					SELECT t.id, t.parent_id FROM ticket t JOIN active a ON a.id = t.id
					UNION SELECT p.id, p.parent_id FROM ticket p JOIN up ON p.id = up.parent_id
				 )
				 SELECT t.id FROM up JOIN ticket t ON t.id = up.id
				 JOIN project p ON p.id = t.project_id
				 WHERE up.parent_id IS NULL
				   AND (? IS NULL AND p.archived_at IS NULL OR p.id = ?)
				 ORDER BY p.key, t.rank, t.id`,
			)
			.all(IN_PROGRESS, IN_REVIEW, TO_VERIFY, projectId, projectId) as {
			id: number;
		}[];
		return rows.map((r) => r.id);
	}

	/** `blocks` edges with both ends under `rootId` (inclusive). */
	private edges(rootId: number): StreamEdge[] {
		return this.db
			.prepare(
				`WITH RECURSIVE tree(id) AS (
					SELECT ? UNION ALL
					SELECT c.id FROM ticket c JOIN tree ON c.parent_id = tree.id
				 )
				 SELECT ${externalIdSql("s")} AS "from", ${externalIdSql("t")} AS "to"
				 FROM edge e JOIN ticket s ON s.id = e.source_id JOIN ticket t ON t.id = e.target_id
				 WHERE e.kind = ? AND e.source_id IN tree AND e.target_id IN tree
				 ORDER BY e.source_id, e.target_id`,
			)
			.all(rootId, BLOCKS) as StreamEdge[];
	}
}

function toNode(ticket: Ticket): StreamNode {
	return {
		id: ticket.id,
		title: ticket.title,
		status: ticket.status,
		state: stateOf(ticket),
		parent: ticket.parent,
		claim: ticket.claim,
	};
}

/** The derived state of one ticket (see `StreamState`). */
export function stateOf(ticket: Ticket): StreamState {
	switch (ticket.status) {
		case CLOSED:
			return "done";
		case IN_REVIEW:
			return "in_review";
		case TO_VERIFY:
			return "to_verify";
		case IN_PROGRESS:
			return ticket.claim && !ticket.claim.stale ? "in_progress" : "stale";
		default:
			return ticket.blocked ? "blocked" : "ready";
	}
}
