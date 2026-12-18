import { z } from "zod";
import { queryBoolean, timestamp } from "./envelope.js";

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
	/** When the search index last scanned the brain; null if never. */
	indexed_at: timestamp.nullable(),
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

/** The brain a project rooted at `root` defaults to. */
export const resolveBrainQuery = z.strictObject({ root: z.string().min(1) });
/** `null` when no brain's default_for contains the root and there is no single fallback. */
export const resolveBrainResponse = brainSchema.nullable();

export const reindexBrainsRequest = z.strictObject({
	/** Omit to reindex every brain. */
	brain: brainName.optional(),
});

export const reindexResultSchema = z.object({
	brain: brainName,
	/** New or changed files written to the index. */
	indexed: z.number().int().min(0),
	/** Index rows dropped because their file is gone. */
	removed: z.number().int().min(0),
	/** Unreadable entries and files over 1 MiB. */
	skipped: z.number().int().min(0),
	/** The brain's directory is missing (all-brains reindex only; nothing changed). */
	missing: z.boolean(),
});
export type ReindexResult = z.infer<typeof reindexResultSchema>;
export const reindexBrainsResponse = z.array(reindexResultSchema);

export const searchBrainsQuery = z.strictObject({
	q: z.string().min(1).max(1000),
	brain: brainName.optional(),
	/** Limit to this project's brain section. */
	project: z.string().min(1).optional(),
	/** Limit to `shared/`. */
	shared: queryBoolean.optional(),
	limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const brainHitSchema = z.object({
	brain: brainName,
	/** Relative to the brain, `/`-separated. */
	rel_path: z.string(),
	abs_path: z.string(),
	title: z.string(),
	/** Matching excerpt with hits in `«...»`. */
	snippet: z.string(),
});
export type BrainHit = z.infer<typeof brainHitSchema>;
export const brainSearchResponse = z.array(brainHitSchema);
