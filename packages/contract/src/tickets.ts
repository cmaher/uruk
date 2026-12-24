import { z } from "zod";
import { queryBoolean, queryList, timestamp } from "./envelope.js";
import { projectKey } from "./projects.js";

/** Mirrors of the core enum unions (checked against core by a server test). */
export const TICKET_TYPES = ["task", "design", "reminder"] as const;
export const TICKET_STATUSES = [
	"open",
	"in_progress",
	"in_review",
	"to_verify",
	"closed",
] as const;
export const EDGE_KINDS = ["blocks", "relates_to"] as const;

export const ticketTypeSchema = z.enum(TICKET_TYPES);
export const ticketStatusSchema = z.enum(TICKET_STATUSES);
export const edgeKindSchema = z.enum(EDGE_KINDS);
/** 0 = critical … 4 = backlog. Mirrors core's `PRIORITIES`. */
export const PRIORITIES = [0, 1, 2, 3, 4] as const;
export const prioritySchema = z.number().int().min(0).max(4);
export const DEFAULT_PRIORITY = 2;
/** Requests may use type aliases (`code`, `epic`, `t`, `d`, `r`); core normalises them. */
export const ticketTypeInput = z.string().min(1);
/** A live external ticket ID (`gs-42`) or a retired alias. */
export const ticketRef = z.string().min(1);
/** A feature (`mcraft-F3`, general `F-93`) or roadmap (`mcraft-R1`, `R-14`) ID, live or retired. */
export const planRef = z.string().min(1);

/** Mirrors core's `AGENT_HARNESSES`. */
export const AGENT_HARNESSES = ["claude", "codex", "agy"] as const;
export const agentHarnessSchema = z.enum(AGENT_HARNESSES);

/** The session's worker a claimed ticket is assigned to. */
export const claimWorkerSchema = z.object({
	name: z.string(),
	agent_type: z.string().nullable(),
	last_seen_at: timestamp,
	/** Live and unseen for a while. */
	quiet: z.boolean(),
});

/** The agent session holding a ticket. */
export const ticketClaimSchema = z.object({
	/** The session's number (the `#<n>` in its name). */
	session: z.number().int(),
	/** `<harness>@<host>#<session>` */
	name: z.string(),
	harness: agentHarnessSchema,
	host: z.string(),
	last_seen_at: timestamp,
	/** No heartbeat for 30 minutes: another session may take the ticket. */
	stale: z.boolean(),
	worker: claimWorkerSchema.nullable(),
});
export type TicketClaim = z.infer<typeof ticketClaimSchema>;

export const ticketSchema = z.object({
	id: z.string(),
	project: projectKey,
	repo: z.string().nullable(),
	feature: z.string().nullable(),
	parent: z.string().nullable(),
	type: ticketTypeSchema,
	status: ticketStatusSchema,
	priority: prioritySchema,
	rank: z.string(),
	title: z.string(),
	body: z.string(),
	branch: z.string().nullable(),
	created_at: timestamp,
	updated_at: timestamp,
	children_total: z.number().int(),
	children_closed: z.number().int(),
	/** True when any transitive blocker is not closed. */
	blocked: z.boolean(),
	claim: ticketClaimSchema.nullable(),
});
export type Ticket = z.infer<typeof ticketSchema>;

export const metaSchema = z.record(z.string(), z.string());

export const activitySchema = z.object({
	timestamp,
	author: z.string(),
	message: z.string(),
	meta: metaSchema,
});
export type Activity = z.infer<typeof activitySchema>;

export const ticketEdgeSchema = z.object({
	kind: edgeKindSchema,
	/**
	 * For `blocks`, `outgoing` means this ticket blocks `other` and `incoming`
	 * that `other` blocks it. `relates_to` links are symmetric, so their
	 * direction only records which side created the link and carries no meaning.
	 */
	direction: z.enum(["outgoing", "incoming"]),
	other: z.string(),
});
export type TicketEdge = z.infer<typeof ticketEdgeSchema>;

export const ticketDetailSchema = ticketSchema.extend({
	meta: metaSchema,
	edges: z.array(ticketEdgeSchema),
	activities: z.array(activitySchema),
});
export type TicketDetail = z.infer<typeof ticketDetailSchema>;

export const createTicketRequest = z.strictObject({
	project: projectKey,
	title: z.string().min(1),
	type: ticketTypeInput.optional(),
	priority: prioritySchema.optional(),
	body: z.string().optional(),
	parent: ticketRef.optional(),
	repo: z.string().min(1).optional(),
	feature: planRef.optional(),
	branch: z.string().min(1).optional(),
});

export const updateTicketRequest = z.strictObject({
	title: z.string().min(1).optional(),
	body: z.string().optional(),
	type: ticketTypeInput.optional(),
	status: ticketStatusSchema.optional(),
	priority: prioritySchema.optional(),
	parent: ticketRef.nullable().optional(),
	repo: z.string().min(1).nullable().optional(),
	feature: planRef.nullable().optional(),
	branch: z.string().min(1).nullable().optional(),
	/**
	 * Allow closing a ticket that has open children; with `session_id` and
	 * in_progress, take the claim from a live holder.
	 */
	force: z.boolean().optional(),
	/** The calling agent session: in_progress claims, closed releases. */
	session_id: z.number().int().positive().optional(),
	/** With `session_id` and in_progress: the session's worker on the ticket (name or agent id). */
	worker: z.string().min(1).optional(),
	/** With `session_id` and in_progress: clear the ticket's worker. */
	no_worker: z.literal(true).optional(),
});
export type UpdateTicketRequest = z.infer<typeof updateTicketRequest>;

/** Largest `limit` accepted by `GET /api/tickets/query`. */
export const MAX_TICKET_PAGE = 500;

/** Query objects are strict: an unknown parameter is an error. */
export const listTicketsQuery = z.strictObject({
	/** Comma-separated project keys. */
	project: queryList.optional(),
	/** Comma-separated statuses; default `open` (every status with `all`). */
	status: queryList.pipe(z.array(ticketStatusSchema)).optional(),
	type: ticketTypeInput.optional(),
	feature: planRef.optional(),
	parent: ticketRef.optional(),
	/** Root of a subtree: the ticket and all its descendants. */
	tree: ticketRef.optional(),
	/** Include child tickets and every status. */
	all: queryBoolean.optional(),
});

/** `GET /api/tickets/query`: one page of a query-language search. */
export const queryTicketsQuery = z.strictObject({
	/** Query-language text; empty or absent = open, in-progress and in-review tickets. */
	q: z.string().optional(),
	/** Page size, 1..MAX_TICKET_PAGE; default 200. */
	limit: z.coerce.number().int().min(1).max(MAX_TICKET_PAGE).optional(),
	offset: z.coerce.number().int().min(0).optional(),
});

export const moveTicketRequest = z.strictObject({
	project: projectKey,
	children: z.boolean().default(true),
});

export const moveTicketResponse = z.object({
	moved: z.array(z.object({ from: z.string(), to: z.string() })),
});
export type MoveTicketResponse = z.infer<typeof moveTicketResponse>;

/** Place an item directly before or after a sibling; exactly one of the two. */
export const rankRequest = z.union(
	[
		z.strictObject({ before: z.string().min(1) }),
		z.strictObject({ after: z.string().min(1) }),
	],
	{ error: "exactly one of before/after is required" },
);

export const setMetaRequest = z.strictObject({ value: z.string() });

export const addActivityRequest = z.strictObject({
	author: z.string().min(1),
	message: z.string().min(1),
	meta: metaSchema.optional(),
});

export const listActivitiesQuery = z.strictObject({
	author: z.string().min(1).optional(),
});

/** A list entry; `depth` (0 = the root) is present only for tree listings. */
export const ticketListItemSchema = ticketSchema.extend({
	depth: z.number().int().min(0).optional(),
});
export type TicketListItem = z.infer<typeof ticketListItemSchema>;

export const ticketListResponse = z.array(ticketListItemSchema);

/** One page of matches plus how many match in all. */
export const ticketQueryResponse = z.object({
	tickets: z.array(ticketSchema),
	total: z.number().int().min(0),
});
export const activityListResponse = z.array(activitySchema);
