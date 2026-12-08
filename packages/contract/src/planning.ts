import { z } from "zod";
import { queryList, timestamp } from "./envelope.js";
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
	id: z.string(),
	title: z.string(),
	body: z.string(),
	status: planStatusSchema,
	rank: z.string(),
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
	body: z.string().optional(),
	status: planStatusSchema.optional(),
};
const updatePlanItem = {
	title: z.string().min(1).optional(),
	body: z.string().optional(),
	status: planStatusSchema.optional(),
};

export const createFeatureRequest = z.strictObject({
	...createPlanItem,
	roadmap: planRef.optional(),
});
export type CreateFeatureRequest = z.infer<typeof createFeatureRequest>;
export const updateFeatureRequest = z.strictObject({
	...updatePlanItem,
	roadmap: planRef.nullable().optional(),
});
export type UpdateFeatureRequest = z.infer<typeof updateFeatureRequest>;
export const listFeaturesQuery = z.strictObject({
	roadmap: planRef.optional(),
	/** Comma-separated statuses; absent means every status. */
	status: queryList.pipe(z.array(planStatusSchema)).optional(),
});
export type ListFeaturesQuery = z.infer<typeof listFeaturesQuery>;

export const createRoadmapRequest = z.strictObject({
	...createPlanItem,
	parent: planRef.optional(),
});
export type CreateRoadmapRequest = z.infer<typeof createRoadmapRequest>;
export const updateRoadmapRequest = z.strictObject({
	...updatePlanItem,
	parent: planRef.nullable().optional(),
});
export type UpdateRoadmapRequest = z.infer<typeof updateRoadmapRequest>;
export const listRoadmapsQuery = z.strictObject({
	parent: planRef.optional(),
	/** Comma-separated statuses; absent means every status. */
	status: queryList.pipe(z.array(planStatusSchema)).optional(),
});
export type ListRoadmapsQuery = z.infer<typeof listRoadmapsQuery>;

export const featureListResponse = z.array(featureSchema);
export const roadmapListResponse = z.array(roadmapSchema);
