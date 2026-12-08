import { z } from "zod";
import { timestamp } from "./envelope.js";

/** Lowercase letters, digits and inner dashes; tickets are `<key>-<seq>`. */
export const projectKey = z
	.string()
	.regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/, "project key must be lowercase");

export const projectSchema = z.object({
	key: projectKey,
	name: z.string(),
	root_dir: z.string().nullable(),
	created_at: timestamp.nullable(),
	updated_at: timestamp.nullable(),
});
export type Project = z.infer<typeof projectSchema>;

export const createProjectRequest = z.strictObject({
	key: projectKey,
	name: z.string().min(1).optional(),
	root_dir: z.string().min(1).optional(),
});
export type CreateProjectRequest = z.infer<typeof createProjectRequest>;

export const updateProjectRequest = z.strictObject({
	name: z.string().min(1).optional(),
	root_dir: z.string().min(1).nullable().optional(),
});
export type UpdateProjectRequest = z.infer<typeof updateProjectRequest>;

export const renameProjectRequest = z.strictObject({ new_key: projectKey });
export type RenameProjectRequest = z.infer<typeof renameProjectRequest>;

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
export type CreateRepoRequest = z.infer<typeof createRepoRequest>;

export const resolveCwdQuery = z.strictObject({ cwd: z.string().min(1) });
export type ResolveCwdQuery = z.infer<typeof resolveCwdQuery>;

/** `null` when no project's root_dir contains the cwd. */
export const resolveCwdResponse = z
	.object({ project: projectSchema, repo: repoSchema.nullable() })
	.nullable();
export type ResolveCwdResponse = z.infer<typeof resolveCwdResponse>;

export const projectListResponse = z.array(projectSchema);
export const repoListResponse = z.array(repoSchema);
