import { z } from "zod";
import { timestamp } from "./envelope.js";

/** Lowercase letters, digits and inner dashes. */
export const brainName = z
	.string()
	.regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/, "brain name must be lowercase");

export const brainSchema = z.object({
	name: brainName,
	/** Absolute path of the brain's working tree. */
	path: z.string(),
	remote: z.string().nullable(),
	/** Absolute dir prefix: projects rooted under it default to this brain. */
	default_for: z.string().nullable(),
	created_at: timestamp.nullable(),
	updated_at: timestamp.nullable(),
});
export type Brain = z.infer<typeof brainSchema>;

/** Paths must be absolute; the CLI resolves `~` and relative paths first. */
export const createBrainRequest = z.strictObject({
	name: brainName,
	path: z.string().min(1),
	remote: z.string().min(1).optional(),
	default_for: z.string().min(1).optional(),
});

export const updateBrainRequest = z.strictObject({
	path: z.string().min(1).optional(),
	remote: z.string().min(1).nullable().optional(),
	default_for: z.string().min(1).nullable().optional(),
});

export const brainListResponse = z.array(brainSchema);
