import { z } from "zod";

/**
 * What a live-update event says changed. `reset` (after an import) means
 * "refetch everything"; `settings` lists the changed setting keys.
 */
export const CHANGE_KINDS = [
	"ticket",
	"feature",
	"roadmap",
	"idea",
	"project",
	"view",
	"queue",
	"settings",
	"reset",
] as const;

export const changeKindSchema = z.enum(CHANGE_KINDS);
export type ChangeKind = z.infer<typeof changeKindSchema>;

/**
 * One `data:` message on `GET /api/events`. Ticket events list every changed
 * ticket with its ancestors (rollups) and both ends of a block or link; `ids`
 * is empty for `reset`.
 */
export const changeEventSchema = z.object({
	kind: changeKindSchema,
	ids: z.array(z.string()),
});
export type ChangeEvent = z.infer<typeof changeEventSchema>;
