import { z } from "zod";
import { queryBoolean, timestamp } from "./envelope.js";
import { projectKey } from "./projects.js";
import {
	agentHarnessSchema,
	ticketClaimSchema,
	ticketDetailSchema,
	ticketStatusSchema,
} from "./tickets.js";

/** A ticket an agent session holds. */
export const heldTicketSchema = z.object({
	id: z.string(),
	title: z.string(),
	status: ticketStatusSchema,
});
export type HeldTicket = z.infer<typeof heldTicketSchema>;

/** A registered harness session (Claude Code, Codex, agy) and what it holds. */
export const agentSessionSchema = z.object({
	/** The `#<n>` in its name; path parameter of the session routes. */
	id: z.number().int(),
	/** `<harness>@<host>#<id>` */
	name: z.string(),
	harness: agentHarnessSchema,
	harness_session_id: z.string(),
	host: z.string(),
	/** The harness process. */
	pid: z.number().int(),
	cwd: z.string(),
	project: projectKey.nullable(),
	repo: z.string().nullable(),
	branch: z.string().nullable(),
	started_at: timestamp,
	last_seen_at: timestamp,
	ended_at: timestamp.nullable(),
	/** No heartbeat for 30 minutes: its claims can be taken without force. */
	stale: z.boolean(),
	claims: z.array(heldTicketSchema),
});
export type AgentSession = z.infer<typeof agentSessionSchema>;

/** Registers a session, or refreshes the one with the same harness, harness session id and host. */
export const registerSessionRequest = z.strictObject({
	harness: agentHarnessSchema,
	harness_session_id: z.string().min(1),
	host: z.string().min(1),
	pid: z.number().int().positive(),
	cwd: z.string().min(1),
	/** The registered repo the session works in. */
	repo: z
		.strictObject({ project: projectKey, name: z.string().min(1) })
		.optional(),
	branch: z.string().min(1).nullable().optional(),
});

/** Query objects are strict: an unknown parameter is an error. */
export const listSessionsQuery = z.strictObject({
	/** Include stale sessions; ended sessions are never listed. */
	all: queryBoolean.optional(),
	/** Only sessions on this host. */
	host: z.string().min(1).optional(),
});

export const sessionByPidQuery = z.strictObject({
	host: z.string().min(1),
	pid: z.coerce.number().int().positive(),
});

export const agentSessionListResponse = z.array(agentSessionSchema);
/** The session not ended whose harness process is `pid` on `host`, or null. */
export const sessionByPidResponse = agentSessionSchema.nullable();

export const heartbeatResponse = z.object({
	/** The session had gone stale; its claims may have been taken meanwhile. */
	revived: z.boolean(),
	claims: z.array(heldTicketSchema),
});
export type HeartbeatResponse = z.infer<typeof heartbeatResponse>;

/** `force` takes the ticket from a live holder. */
export const claimTicketRequest = z.strictObject({
	session_id: z.number().int().positive(),
	force: z.boolean().optional(),
});

export const releaseTicketRequest = z.strictObject({
	session_id: z.number().int().positive(),
});

/** `released` is false when the ticket was not held (nothing changed). */
export const releaseTicketResponse = z.object({
	released: z.boolean(),
	ticket: ticketDetailSchema,
});
export type ReleaseTicketResponse = z.infer<typeof releaseTicketResponse>;

/**
 * Mirrors core's `STREAM_STATES`: a stream node's derived state. `stale` is
 * in_progress with no claim or only a stale one; `blocked` is open with an
 * unclosed blocker; `ready` is open and unblocked; `done` is closed.
 */
export const STREAM_STATES = [
	"done",
	"in_progress",
	"in_review",
	"ready",
	"blocked",
	"stale",
] as const;
export const streamStateSchema = z.enum(STREAM_STATES);
export type StreamState = z.infer<typeof streamStateSchema>;

export const streamNodeSchema = z.object({
	id: z.string(),
	title: z.string(),
	status: ticketStatusSchema,
	state: streamStateSchema,
	/** Null for the stream's root. */
	parent: z.string().nullable(),
	claim: ticketClaimSchema.nullable(),
});
export type StreamNode = z.infer<typeof streamNodeSchema>;

/**
 * A parentless ticket whose subtree has work in flight (a claim, or an
 * in_progress / in_review ticket): every node of the subtree (depth-first,
 * root first, closed ones included), the `blocks` edges (blocker → blocked)
 * with both ends inside it, and a mermaid flowchart of it.
 */
export const streamSchema = z.object({
	root: z.string(),
	nodes: z.array(streamNodeSchema),
	edges: z.array(z.object({ from: z.string(), to: z.string() })),
	mermaid: z.string(),
});
export type Stream = z.infer<typeof streamSchema>;

/** Without `project`, streams of every unarchived project. */
export const listStreamsQuery = z.strictObject({
	project: projectKey.optional(),
});

export const streamsResponse = z.object({
	streams: z.array(streamSchema),
	/** Live sessions holding nothing (with `project`, only that project's). */
	idle: z.array(agentSessionSchema),
});
export type StreamsResponse = z.infer<typeof streamsResponse>;
