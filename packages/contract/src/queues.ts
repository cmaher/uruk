import { z } from "zod";
import { wakeRequestSchema, wakeTargetSchema } from "./agents.js";
import { ticketListItemSchema, ticketStatusSchema } from "./tickets.js";

/** The queue used when none is named. */
export const DEFAULT_QUEUE = "main";

/** How many of an item's leaves are in each state (core's `LeafCounts`). */
export const leafCountsSchema = z.object({
	ready: z.number().int(),
	blocked: z.number().int(),
	in_progress: z.number().int(),
	in_review: z.number().int(),
	stale: z.number().int(),
	to_verify: z.number().int(),
});

export const queueEntryRefSchema = z.object({
	id: z.string(),
	title: z.string(),
	status: ticketStatusSchema,
});

/** A queue and its visible (not closed) item count; a queue whose items are all closed is listed with 0. */
export const queueNameSchema = z.object({
	name: z.string(),
	items: z.number().int(),
});
export const queueNameListResponse = z.array(queueNameSchema);

export const queueItemSchema = queueEntryRefSchema.extend({
	/** 1-based among the returned items. */
	position: z.number().int(),
	project: z.string(),
	counts: leafCountsSchema,
});
export const queueItemListResponse = z.array(queueItemSchema);

/** The added items and the bound sessions the sender should wake. */
export const addQueueItemsResponse = z.object({
	items: z.array(queueItemSchema),
	wake: z.array(wakeTargetSchema),
});
export type QueueItem = z.infer<typeof queueItemSchema>;

export const listQueueItemsQuery = z.strictObject({
	/** Include closed tickets. */
	all: z
		.enum(["true", "false"])
		.transform((v) => v === "true")
		.optional(),
});

const skippedItemSchema = queueEntryRefSchema.extend({
	counts: leafCountsSchema,
});

/** What to work on now; `item` is null when nothing is ready. */
export const queueNextResponse = z.object({
	queue: z.string(),
	item: queueEntryRefSchema.nullable(),
	ready: z.array(ticketListItemSchema),
	skipped: z.array(skippedItemSchema),
});
export type QueueNext = z.infer<typeof queueNextResponse>;

/** At most one of these placements. */
const placeFields = {
	first: z.literal(true).optional(),
	before: z.string().min(1).optional(),
	after: z.string().min(1).optional(),
};

const placements = (b: { first?: true; before?: string; after?: string }) =>
	[b.first, b.before, b.after].filter((v) => v !== undefined).length;

/** Tickets added in order, at the end or at one placement. */
export const addQueueItemsRequest = z
	.strictObject({
		tickets: z.array(z.string().min(1)).min(1),
		/** The calling session: named as the sender in the owner's mail, and not mailed itself. */
		session: z.number().int().positive().optional(),
		/** Return (and mark woken) the bound sessions to wake on this host. */
		wake: wakeRequestSchema.optional(),
		...placeFields,
	})
	.refine((b) => placements(b) <= 1, {
		error: "at most one of first/before/after is allowed",
	});

/** Exactly one placement. */
export const rankQueueItemRequest = z
	.strictObject(placeFields)
	.refine((b) => placements(b) === 1, {
		error: "exactly one of first/before/after is required",
	});

/** Binds the session to a queue (a name), or unbinds it with null. */
export const bindSessionQueueRequest = z.strictObject({
	queue: z.string().min(1).nullable(),
});
