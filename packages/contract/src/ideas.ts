import { z } from "zod";
import { queryBoolean, queryList, timestamp } from "./envelope.js";
import { projectKey } from "./projects.js";
import { planRef } from "./tickets.js";

/** Mirror of core's `IDEA_STATUSES`; changed only by promote, drop and restore. */
export const IDEA_STATUSES = ["open", "promoted", "dropped"] as const;
export const ideaStatusSchema = z.enum(IDEA_STATUSES);
export type IdeaStatus = z.infer<typeof ideaStatusSchema>;

export const ideaSchema = z.object({
	/** `<project>-I<n>`, or `I-<n>` for a general idea. */
	id: z.string(),
	title: z.string(),
	body: z.string(),
	/** Null for a general idea. */
	project: projectKey.nullable(),
	status: ideaStatusSchema,
	/** Current ID of the feature or roadmap it became. */
	promoted_to: z.string().nullable(),
	created_at: timestamp,
	updated_at: timestamp,
});
export type Idea = z.infer<typeof ideaSchema>;

export const createIdeaRequest = z.strictObject({
	title: z.string().min(1),
	body: z.string().optional(),
	/** `null` or absent = general. */
	project: projectKey.nullable().optional(),
});

export const updateIdeaRequest = z.strictObject({
	title: z.string().min(1).optional(),
	body: z.string().optional(),
	/** Moves the idea, which gets a new ID there; `null` = general. */
	project: projectKey.nullable().optional(),
});

export const listIdeasQuery = z.strictObject({
	/** Only this project's ideas; not with `general`. */
	project: projectKey.optional(),
	/** Only general ideas. */
	general: queryBoolean.optional(),
	/** Comma-separated statuses; absent means open ones only. */
	status: queryList.pipe(z.array(ideaStatusSchema)).optional(),
});

/** Creates a feature (optionally in a roadmap) or a roadmap from the idea. */
export const promoteIdeaRequest = z.discriminatedUnion("to", [
	z.strictObject({ to: z.literal("feature"), roadmap: planRef.optional() }),
	z.strictObject({ to: z.literal("roadmap") }),
]);

export const ideaListResponse = z.array(ideaSchema);
