import { z } from "zod";

/** Must stay identical to `VIEW_COLUMNS` in `@uruk/core` (checked by a server test). */
export const VIEW_COLUMNS = [
	"id",
	"title",
	"status",
	"type",
	"priority",
	"project",
	"repo",
	"feature",
	"parent",
	"children",
	"blocked",
	"updated",
	"created",
	"branch",
] as const;

export const viewColumnSchema = z.enum(VIEW_COLUMNS);

/** A saved ticket query; `id` is `V-<seq>`. */
export const viewSchema = z.object({
	id: z.string(),
	name: z.string(),
	query: z.string(),
	/** Empty: the client's default columns. */
	columns: z.array(viewColumnSchema),
	rank: z.string(),
	created_at: z.string(),
	updated_at: z.string(),
});

export const viewListResponse = z.array(viewSchema);

/** The query must parse (`invalid_argument` with the error spans otherwise). */
export const createViewRequest = z.strictObject({
	name: z.string().min(1),
	query: z.string(),
	columns: z.array(viewColumnSchema).optional(),
});

export const updateViewRequest = z.strictObject({
	name: z.string().min(1).optional(),
	query: z.string().optional(),
	columns: z.array(viewColumnSchema).optional(),
});
