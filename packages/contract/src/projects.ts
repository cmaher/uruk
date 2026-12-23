import { z } from "zod";
import { brainName } from "./brains.js";
import { timestamp } from "./envelope.js";

/** Lowercase letters, digits and inner dashes; tickets are `<key>-<seq>`. */
export const projectKey = z
	.string()
	.regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/, "project key must be lowercase");

export const projectSchema = z.object({
	key: projectKey,
	name: z.string(),
	root_dir: z.string().nullable(),
	brain: brainName.nullable(),
	/** Relative to the brain; `projects/<key>` unless set. */
	brain_section: z.string().nullable(),
	/** Absolute `<brain path>/<brain_section>`. */
	brain_dir: z.string().nullable(),
	/** Archived projects drop out of the web UI's pickers; null while active. */
	archived_at: timestamp.nullable(),
	created_at: timestamp.nullable(),
	updated_at: timestamp.nullable(),
});
export type Project = z.infer<typeof projectSchema>;

export const createProjectRequest = z.strictObject({
	key: projectKey,
	name: z.string().min(1).optional(),
	root_dir: z.string().min(1).optional(),
});

export const updateProjectRequest = z.strictObject({
	name: z.string().min(1).optional(),
	root_dir: z.string().min(1).nullable().optional(),
	/** `null` clears the brain and its section. */
	brain: brainName.nullable().optional(),
	/** `null` resets it to `projects/<key>`. */
	brain_section: z.string().min(1).nullable().optional(),
	/** Archive (an already archived project keeps its archived_at) or unarchive. */
	archived: z.boolean().optional(),
});

/** What deleting an archived project removes; `unparented` children in other projects become top-level, `features`, `roadmaps` and `ideas` become general. */
export const projectDeletionSchema = z.object({
	key: projectKey,
	tickets: z.number().int(),
	edges: z.number().int(),
	activities: z.number().int(),
	meta: z.number().int(),
	aliases: z.number().int(),
	repos: z.number().int(),
	unparented: z.number().int(),
	features: z.number().int(),
	roadmaps: z.number().int(),
	ideas: z.number().int(),
});
export type ProjectDeletion = z.infer<typeof projectDeletionSchema>;

export const renameProjectRequest = z.strictObject({ new_key: projectKey });

export const repoSchema = z.object({
	project: projectKey,
	name: z.string(),
	/** Relative to the project's root_dir. */
	path: z.string(),
});
export type Repo = z.infer<typeof repoSchema>;

export const createRepoRequest = z.strictObject({
	name: z.string().min(1),
	path: z.string().min(1).optional(),
});

export const resolveCwdQuery = z.strictObject({ cwd: z.string().min(1) });

/** `null` when no project's root_dir contains the cwd. */
export const resolveCwdResponse = z
	.object({ project: projectSchema, repo: repoSchema.nullable() })
	.nullable();
export type ResolveCwdResponse = z.infer<typeof resolveCwdResponse>;

export const projectListResponse = z.array(projectSchema);
export const repoListResponse = z.array(repoSchema);
