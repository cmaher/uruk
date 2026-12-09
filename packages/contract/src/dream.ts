import { z } from "zod";
import { brainName } from "./brains.js";
import { timestamp } from "./envelope.js";

/** Mirrors core's DREAM_OUTCOMES. */
export const DREAM_OUTCOMES = ["ok", "failed", "abandoned"] as const;
export type DreamOutcome = (typeof DREAM_OUTCOMES)[number];
export const dreamOutcomeSchema = z.enum(DREAM_OUTCOMES);

/** Mirrors core's LINK_KINDS; `ref` candidates come from `@uruk/dream`, not the server. */
export const LINK_KINDS = ["markdown", "ref", "ticket", "duplicate"] as const;

export const linkCandidateSchema = z.object({
	kind: z.enum(LINK_KINDS),
	/** The brain sections involved (`shared`, `projects/<key>`), sorted. */
	sections: z.array(z.string()),
	/** What connects them: paths, the link as written, ticket edges, the shared title. */
	evidence: z.array(z.string()),
	/** When a markdown link was first indexed; null for other kinds. */
	created_at: timestamp.nullable(),
});
export type LinkCandidate = z.infer<typeof linkCandidateSchema>;
export const brainLinksResponse = z.array(linkCandidateSchema);

export const dreamRunSchema = z.object({
	id: z.number().int(),
	brain: brainName,
	started_at: timestamp,
	/** The Rex block running the agent. */
	rex_block: z.string(),
	finished_at: timestamp.nullable(),
	outcome: dreamOutcomeSchema.nullable(),
});

export const dreamRunsResponse = z.object({
	/** Newest first. */
	runs: z.array(dreamRunSchema),
	/**
	 * Cross-section markdown links indexed since the newest finished run ended
	 * (all, if none finished): links a run added itself never make the brain due again.
	 */
	new_links: z.number().int().min(0),
});

export const startDreamRunRequest = z.strictObject({
	rex_block: z.string().min(1),
});

export const finishDreamRunRequest = z.strictObject({
	outcome: dreamOutcomeSchema,
});
