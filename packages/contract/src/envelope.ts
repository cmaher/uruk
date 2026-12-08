import { z } from "zod";
import { errorCodeSchema } from "./errors.js";

/** Success body: `{"data": ...}`. */
export function dataEnvelope<T extends z.ZodType>(data: T) {
	return z.object({ data });
}

export interface DataEnvelope<T> {
	data: T;
}

/** Error body: `{"error": {"code": "...", "message": "..."}}`. */
export const errorEnvelopeSchema = z.object({
	error: z.object({ code: errorCodeSchema, message: z.string() }),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

/** Parses a boolean query-string flag: `true`/`1` or `false`/`0`. */
export const queryBoolean = z
	.enum(["true", "false", "1", "0"])
	.transform((v) => v === "true" || v === "1");

/** Parses a comma-separated query-string list, dropping empty entries. */
export const queryList = z
	.string()
	.transform((v) => v.split(",").filter((item) => item !== ""));

/** `GET /health` data. */
export const healthResponse = z.object({ status: z.literal("ok") });

/** RFC 3339 UTC timestamp string; only the `Z` suffix is accepted. */
export const timestamp = z.iso.datetime();
