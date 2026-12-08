import { z } from "zod";
import { queryBoolean, queryList, timestamp } from "./envelope.js";
import { projectKey } from "./projects.js";

/** Mirrors of the core enum unions (checked against core by a server test). */
export const TICKET_TYPES = ["task", "design", "reminder"] as const;
export const TICKET_STATUSES = ["open", "in_progress", "closed"] as const;
export const EDGE_KINDS = ["blocks", "relates_to"] as const;

export const ticketTypeSchema = z.enum(TICKET_TYPES);
export const ticketStatusSchema = z.enum(TICKET_STATUSES);
export const edgeKindSchema = z.enum(EDGE_KINDS);
/** 0 = critical … 4 = backlog. Mirrors core's `PRIORITIES`. */
export const prioritySchema = z.number().int().min(0).max(4);
export const DEFAULT_PRIORITY = 2;
/** Requests may use type aliases (`code`, `epic`, `t`, `d`, `r`); core normalises them. */
export const ticketTypeInput = z.string().min(1);
/** A live external ticket ID (`gs-42`) or a retired alias. */
export const ticketRef = z.string().min(1);
/** A feature (`F-3`) or roadmap (`R-1`) external ID. */
export const planRef = z.string().min(1);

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
export type CreateTicketRequest = z.infer<typeof createTicketRequest>;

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
	/** Allow closing a ticket that has open children. */
	force: z.boolean().optional(),
});
export type UpdateTicketRequest = z.infer<typeof updateTicketRequest>;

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
export type ListTicketsQuery = z.infer<typeof listTicketsQuery>;

export const moveTicketRequest = z.strictObject({
	project: projectKey,
	children: z.boolean().default(true),
});
export type MoveTicketRequest = z.infer<typeof moveTicketRequest>;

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
export type RankRequest = z.infer<typeof rankRequest>;

export const setMetaRequest = z.strictObject({ value: z.string() });
export type SetMetaRequest = z.infer<typeof setMetaRequest>;

export const addActivityRequest = z.strictObject({
	author: z.string().min(1),
	message: z.string().min(1),
	meta: metaSchema.optional(),
});
export type AddActivityRequest = z.infer<typeof addActivityRequest>;

export const listActivitiesQuery = z.strictObject({
	author: z.string().min(1).optional(),
});
export type ListActivitiesQuery = z.infer<typeof listActivitiesQuery>;

/** A list entry; `depth` (0 = the root) is present only for tree listings. */
export const ticketListItemSchema = ticketSchema.extend({
	depth: z.number().int().min(0).optional(),
});
export type TicketListItem = z.infer<typeof ticketListItemSchema>;

export const ticketListResponse = z.array(ticketListItemSchema);
export const activityListResponse = z.array(activitySchema);
