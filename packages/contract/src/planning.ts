import { z } from "zod";
import { queryBoolean, queryList, timestamp } from "./envelope.js";
import { projectKey } from "./projects.js";
import { planRef, TICKET_STATUSES } from "./tickets.js";

/** Mirror of core's `PLAN_STATUSES` (feature and roadmap status). */
export const PLAN_STATUSES = [
	"backlog",
	"planned",
	"in_progress",
	"completed",
	"canceled",
] as const;
export const planStatusSchema = z.enum(PLAN_STATUSES);
export type PlanStatus = z.infer<typeof planStatusSchema>;

const count = z.number().int().min(0);
export const ticketCountsSchema = z.record(z.enum(TICKET_STATUSES), count);
export const featureCountsSchema = z.record(planStatusSchema, count);

const planItem = {
	/** `<project>-F<n>` / `<project>-R<n>`, or `F-<n>` / `R-<n>` for a general item. */
	id: z.string(),
	/** Null for a general item. */
	project: projectKey.nullable(),
	title: z.string(),
	body: z.string(),
	status: planStatusSchema,
	rank: z.string(),
	/** The idea it was promoted from. */
	idea: z.string().nullable(),
	created_at: timestamp.nullable(),
	updated_at: timestamp.nullable(),
};

export const featureSchema = z.object({
	...planItem,
	roadmap: z.string().nullable(),
	ticket_counts: ticketCountsSchema,
});
export type Feature = z.infer<typeof featureSchema>;

export const roadmapSchema = z.object({
	...planItem,
	parent: z.string().nullable(),
	feature_counts: featureCountsSchema,
	/** Tickets under this roadmap's features, recursive over child roadmaps. */
	ticket_counts: ticketCountsSchema,
});
export type Roadmap = z.infer<typeof roadmapSchema>;

const createPlanItem = {
	title: z.string().min(1),
	/** `null` = general; absent = the given roadmap's or parent's project, else general. */
	project: projectKey.nullable().optional(),
	body: z.string().optional(),
	status: planStatusSchema.optional(),
};
const updatePlanItem = {
	title: z.string().min(1).optional(),
	/** Moves the item, which gets a new ID there; `null` = general. */
	project: projectKey.nullable().optional(),
	body: z.string().optional(),
	status: planStatusSchema.optional(),
};

const listPlanItems = {
	/** Only this project's items; not with `general`. */
	project: projectKey.optional(),
	/** Only general items. */
	general: queryBoolean.optional(),
	/** Comma-separated statuses; absent means every status. */
	status: queryList.pipe(z.array(planStatusSchema)).optional(),
};

export const createFeatureRequest = z.strictObject({
	...createPlanItem,
	roadmap: planRef.optional(),
});
export const updateFeatureRequest = z.strictObject({
	...updatePlanItem,
	roadmap: planRef.nullable().optional(),
});
export const listFeaturesQuery = z.strictObject({
	...listPlanItems,
	roadmap: planRef.optional(),
});

export const createRoadmapRequest = z.strictObject({
	...createPlanItem,
	parent: planRef.optional(),
});
export const updateRoadmapRequest = z.strictObject({
	...updatePlanItem,
	parent: planRef.nullable().optional(),
});
export const listRoadmapsQuery = z.strictObject({
	...listPlanItems,
	parent: planRef.optional(),
});

export const featureListResponse = z.array(featureSchema);
export const roadmapListResponse = z.array(roadmapSchema);
