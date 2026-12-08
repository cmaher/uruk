import type { EdgeKind, Priority, TicketStatus, TicketType } from "../model.js";

/** A ticket as clients see it: every reference is an external ID. */
export interface Ticket {
	/** `<project.key>-<seq>` */
	id: string;
	project: string;
	/** Repo name within the project. */
	repo: string | null;
	/** `F-<seq>` */
	feature: string | null;
	parent: string | null;
	type: TicketType;
	status: TicketStatus;
	priority: Priority;
	rank: string;
	title: string;
	body: string;
	branch: string | null;
	created_at: string;
	updated_at: string;
	children_total: number;
	children_closed: number;
	/** True when a chain of unclosed blockers leads to this ticket. */
	blocked: boolean;
}

/** A list entry; `depth` (0 = the root) is set only for tree listings. */
export interface TicketListItem extends Ticket {
	depth?: number;
}

export type EdgeDirection = "outgoing" | "incoming";

export interface TicketEdge {
	kind: EdgeKind;
	/** `outgoing`: this ticket is the source (it blocks / links to `other`). */
	direction: EdgeDirection;
	other: string;
}

export interface Activity {
	timestamp: string;
	author: string;
	message: string;
	meta: Record<string, string>;
}

export interface TicketDetail extends Ticket {
	meta: Record<string, string>;
	edges: TicketEdge[];
	activities: Activity[];
}

export interface CreateTicket {
	project: string;
	title: string;
	/** A type or one of its aliases (`code`, `epic`, `t`, `d`, `r`). */
	type?: string | undefined;
	priority?: number | undefined;
	body?: string | undefined;
	parent?: string | undefined;
	repo?: string | undefined;
	feature?: string | undefined;
	branch?: string | undefined;
}

/** `null` clears a nullable field; `undefined` leaves it unchanged. */
export interface UpdateTicket {
	title?: string | undefined;
	body?: string | undefined;
	type?: string | undefined;
	status?: TicketStatus | undefined;
	priority?: number | undefined;
	branch?: string | null | undefined;
	parent?: string | null | undefined;
	repo?: string | null | undefined;
	feature?: string | null | undefined;
	/** Allow closing a ticket that has open or in-progress children. */
	force?: boolean | undefined;
}

export interface ListTickets {
	/** Project keys; empty or absent means every project. */
	projects?: string[] | undefined;
	/** Defaults to `open` (no filter when `all`). */
	statuses?: TicketStatus[] | undefined;
	type?: string | undefined;
	feature?: string | undefined;
	/** Direct children of this ticket. */
	parent?: string | undefined;
	/** This ticket and all its descendants, depth-first by rank, with `depth`. */
	tree?: string | undefined;
	/** Include child tickets and every status; otherwise top-level only, status open. */
	all?: boolean | undefined;
}

/** The stored row, internal IDs included. Never returned to clients. */
export interface TicketRow {
	id: number;
	project_id: number;
	seq: number;
	repo_id: number | null;
	feature_id: number | null;
	parent_id: number | null;
	type: TicketType;
	status: TicketStatus;
	priority: Priority;
	rank: string;
	title: string;
	body: string;
	branch: string | null;
	created_at: string;
	updated_at: string;
}
