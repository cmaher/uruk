import { z } from "zod";

/** `POST /import/ur` takes ur's `ur ticket export` JSONL as an application/x-ndjson body (not text/plain, which the TCP guard refuses as a cross-site "simple" type). */
export const importUrRequest = z.string().min(1);

const count = z.number().int().min(0);

/**
 * Records written and left behind. Per record kind, imported plus skipped
 * equals the records in the file (`lifecycle` and `parents_missing` count
 * dropped ticket fields, not records).
 */
export const importUrResponse = z.object({
	imported: z.object({
		projects: count,
		tickets: count,
		edges: count,
		meta: count,
		activities: count,
	}),
	skipped: z.object({
		lifecycle: count,
		ticket_comments: count,
		edges_other: count,
		edges_missing: count,
		edges_duplicate: count,
		meta_other: count,
		meta_missing: count,
		activities_missing: count,
		parents_missing: count,
		kinds_other: count,
	}),
});
export type ImportUrResponse = z.infer<typeof importUrResponse>;
