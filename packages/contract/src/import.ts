import { z } from "zod";

/** `POST /import/ur` takes ur's `ur ticket export` JSONL as a text/plain body. */
export const importUrRequest = z.string().min(1);

const countsByKind = z.record(z.string(), z.number().int().min(0));

/** Counts per record kind (ticket, edge, meta, activity, ticket_comment, ...). */
export const importUrResponse = z.object({
	imported: countsByKind,
	skipped: countsByKind,
});
export type ImportUrResponse = z.infer<typeof importUrResponse>;
