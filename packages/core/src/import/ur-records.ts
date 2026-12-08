import { z } from "zod";
import { UrukError } from "../errors.js";
import {
	PRIORITIES,
	type Priority,
	parseTicketStatus,
	type TicketStatus,
	type TicketType,
} from "../model.js";

/**
 * Record shapes of `ur ticket export`: one JSON object per line, discriminated
 * by `_kind`, with the row's columns as the other fields (see ur's
 * `crates/server/src/ticket_export/mod.rs`). Unknown fields are ignored.
 */
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().min(1);

const ticketRecord = z.object({
	id,
	project: z.string(),
	type: z.string(),
	status: z.string(),
	lifecycle_status: z.string().optional(),
	lifecycle_managed: z.boolean().optional(),
	priority: z.number().int(),
	parent_id: id.nullable(),
	title: z.string().min(1),
	body: z.string(),
	branch: z.string().nullable(),
	created_at: timestamp,
	updated_at: timestamp,
});
const edgeRecord = z.object({ source_id: id, target_id: id, kind: z.string() });
const metaRecord = z.object({
	entity_id: id,
	entity_type: z.string(),
	key: z.string().min(1),
	value: z.string(),
});
const activityRecord = z.object({
	id,
	ticket_id: id,
	timestamp,
	author: z.string(),
	message: z.string(),
});

/** ur ticket types; ur's `spike` has no uruk equivalent and becomes a task. */
const UR_TYPES: Readonly<Record<string, TicketType>> = {
	code: "task",
	epic: "task",
	spike: "task",
	task: "task",
	design: "design",
	reminder: "reminder",
};
/** ur's default lifecycle; any other value is state the import drops. */
const UR_LIFECYCLE_DEFAULT = "open";

export interface UrTicket {
	line: number;
	id: string;
	project: string;
	type: TicketType;
	status: TicketStatus;
	priority: Priority;
	parentId: string | null;
	title: string;
	body: string;
	branch: string | null;
	createdAt: string;
	updatedAt: string;
	/** ur workflow lifecycle state that uruk does not keep. */
	hasLifecycle: boolean;
}
export type UrEdge = z.infer<typeof edgeRecord>;
export type UrMeta = z.infer<typeof metaRecord> & { line: number };
export type UrActivity = z.infer<typeof activityRecord>;

export interface UrExport {
	tickets: UrTicket[];
	edges: UrEdge[];
	meta: UrMeta[];
	activities: UrActivity[];
	ticketComments: number;
	otherKinds: number;
}

/** Parses and validates every line; failures are `invalid_argument` naming the line. */
export function parseUrExport(jsonl: string): UrExport {
	const out: UrExport = {
		tickets: [],
		edges: [],
		meta: [],
		activities: [],
		ticketComments: 0,
		otherKinds: 0,
	};
	const lines = jsonl.split("\n");
	for (const [index, text] of lines.entries()) {
		const line = index + 1;
		if (text.trim() === "") continue;
		const record = parseLine(text, line);
		switch (record._kind) {
			case "ticket":
				out.tickets.push(toTicket(check(ticketRecord, record, line), line));
				break;
			case "edge":
				out.edges.push(check(edgeRecord, record, line));
				break;
			case "meta":
				out.meta.push({ ...check(metaRecord, record, line), line });
				break;
			case "activity": {
				const activity = check(activityRecord, record, line);
				out.activities.push({
					...activity,
					timestamp: iso(activity.timestamp),
				});
				break;
			}
			case "ticket_comment":
				out.ticketComments += 1;
				break;
			default:
				out.otherKinds += 1;
		}
	}
	return out;
}

function parseLine(text: string, line: number): { _kind: unknown } {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (err) {
		throw lineError(line, `invalid JSON: ${(err as Error).message}`);
	}
	if (typeof value !== "object" || value === null || !("_kind" in value)) {
		throw lineError(line, "expected a JSON object with a _kind field");
	}
	return value;
}

function check<T>(schema: z.ZodType<T>, value: unknown, line: number): T {
	const result = schema.safeParse(value);
	if (!result.success) {
		const issue = result.error.issues[0];
		throw lineError(
			line,
			`${issue?.path.join(".") || "record"}: ${issue?.message ?? "invalid"}`,
		);
	}
	return result.data;
}

function toTicket(r: z.infer<typeof ticketRecord>, line: number): UrTicket {
	const type = Object.hasOwn(UR_TYPES, r.type) ? UR_TYPES[r.type] : undefined;
	if (type === undefined) {
		throw lineError(line, `unknown ur ticket type: ${r.type}`);
	}
	if (!(PRIORITIES as readonly number[]).includes(r.priority)) {
		throw lineError(line, `priority must be 0-4, got ${r.priority}`);
	}
	let status: TicketStatus;
	try {
		status = parseTicketStatus(r.status);
	} catch (err) {
		throw lineError(line, (err as Error).message);
	}
	return {
		line,
		id: r.id,
		project: r.project,
		type,
		status,
		priority: r.priority as Priority,
		parentId: r.parent_id,
		title: r.title,
		body: r.body,
		branch: r.branch,
		createdAt: iso(r.created_at),
		updatedAt: iso(r.updated_at),
		hasLifecycle:
			r.lifecycle_managed === true ||
			(r.lifecycle_status ?? UR_LIFECYCLE_DEFAULT) !== UR_LIFECYCLE_DEFAULT,
	};
}

/** ur mixes `…Z` and `….nnnnnnnnn+00:00`; uruk stores `toISOString()` form. */
function iso(value: string): string {
	return new Date(value).toISOString();
}

export function lineError(line: number, message: string): UrukError {
	return new UrukError("invalid_argument", `line ${line}: ${message}`);
}
