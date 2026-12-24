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

/** A session's subagent worker. */
export const agentWorkerSchema = z.object({
	name: z.string(),
	agent_type: z.string().nullable(),
	harness_agent_id: z.string().nullable(),
	started_at: timestamp,
	last_seen_at: timestamp,
	ended_at: timestamp.nullable(),
	/** Live and unseen for a while. */
	quiet: z.boolean(),
});
export type AgentWorker = z.infer<typeof agentWorkerSchema>;

/** `<harness>@<host>#<id>`: a session name (anything else is a ticket ref or queue name). */
export const SESSION_NAME = /^[^@#\s]+@[^@#\s]+#(\d+)$/;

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
	/** The queue the session is bound to, if any. */
	queue: z.string().nullable(),
	/** The Rex pane the session runs in, if any. */
	rex_block: z.string().nullable(),
	rex_server: z.string().nullable(),
	started_at: timestamp,
	last_seen_at: timestamp,
	ended_at: timestamp.nullable(),
	/** No heartbeat for 30 minutes: its claims can be taken without force. */
	stale: z.boolean(),
	claims: z.array(heldTicketSchema),
	/** Its live (not ended) workers, oldest first. */
	workers: z.array(agentWorkerSchema),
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
	/** `REX_BLOCK` / `REX_SERVER` of the harness process, for waking it when idle. */
	rex_block: z.string().min(1).nullable().optional(),
	rex_server: z.string().min(1).nullable().optional(),
});

/** Query objects are strict: an unknown parameter is an error. */
export const listSessionsQuery = z.strictObject({
	/** Include stale sessions; ended sessions are never listed. */
	all: queryBoolean.optional(),
	/** Only sessions on this host. */
	host: z.string().min(1).optional(),
});

export const agentSessionListResponse = z.array(agentSessionSchema);

/** A worker with the session it belongs to. */
export const listedWorkerSchema = agentWorkerSchema.extend({
	session: z.number().int(),
	session_name: z.string(),
});
export type ListedWorker = z.infer<typeof listedWorkerSchema>;

/** Starts (or revives) a worker; `name` defaults to `w<n>`. */
export const startWorkerRequest = z.strictObject({
	name: z.string().min(1).optional(),
	harness_agent_id: z.string().min(1).optional(),
	agent_type: z.string().min(1).optional(),
});

/** `quiet`: only quiet workers; `all`: ended ones too. */
export const listWorkersQuery = z.strictObject({
	quiet: queryBoolean.optional(),
	all: queryBoolean.optional(),
});

export const workerListResponse = z.array(listedWorkerSchema);

/** Mail delivered by a heartbeat (marked read): sender name (null: a human) and ticket ref for ticket mail. */
export const deliveredMessageSchema = z.object({
	from: z.string().nullable(),
	ticket: z.string().nullable(),
	body: z.string(),
});
export type DeliveredMessage = z.infer<typeof deliveredMessageSchema>;

export const heartbeatResponse = z.object({
	/** The session had gone stale; its claims may have been taken meanwhile. */
	revived: z.boolean(),
	claims: z.array(heldTicketSchema),
	/** The oldest pending mail, within the delivery caps (3 messages, about 2 KB). */
	messages: z.array(deliveredMessageSchema),
	/** Pending mail left after this delivery. */
	more: z.number().int(),
});
export type HeartbeatResponse = z.infer<typeof heartbeatResponse>;

/**
 * `force` takes the ticket from a live holder. `worker` (a name or agent id of
 * the session's worker, made if unknown) assigns the ticket to it; `no_worker`
 * clears the assignment. The two are mutually exclusive.
 */
export const claimTicketRequest = z.strictObject({
	session_id: z.number().int().positive(),
	force: z.boolean().optional(),
	worker: z.string().min(1).optional(),
	no_worker: z.literal(true).optional(),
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
	"to_verify",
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

/** Mail between agent sessions (mirrors core's `AgentMessage`). */
export const agentMessageSchema = z.object({
	id: z.number().int(),
	/** Sender session name; null when a human sent it (or the sender was pruned). */
	from: z.string().nullable(),
	to_session: z.string().nullable(),
	/** Ticket ref for ticket mail, delivered to whoever holds the ticket. */
	to_ticket: z.string().nullable(),
	body: z.string(),
	created_at: timestamp,
	read_at: timestamp.nullable(),
	read_by: z.string().nullable(),
});
export type AgentMessage = z.infer<typeof agentMessageSchema>;

/** An idle session to wake with Rex: its host and pane. */
export const wakeTargetSchema = z.object({
	session: z.number().int(),
	name: z.string(),
	host: z.string(),
	/** The harness process; a wake is skipped when it is gone. */
	pid: z.number().int(),
	rex_block: z.string(),
	rex_server: z.string().nullable(),
});
export type WakeTarget = z.infer<typeof wakeTargetSchema>;

/**
 * Asks for the recipients to wake: only idle sessions in a Rex pane on `host` (the sender's
 * own host, where its CLI can run rex) are returned, and marked woken.
 */
export const wakeRequestSchema = z.strictObject({ host: z.string().min(1) });

/** The sent message and the recipients the sender should wake. */
export const sendMessageResponse = agentMessageSchema.extend({
	wake: z.array(wakeTargetSchema),
});

/**
 * `to` is a session name (`<harness>@<host>#<id>`; ended sessions get no mail)
 * or a ticket ref (open tickets only). No `from_session_id`: a human sent it.
 */
export const sendMessageRequest = z.strictObject({
	from_session_id: z.number().int().positive().optional(),
	to: z.string().min(1),
	body: z.string().min(1),
	wake: wakeRequestSchema.optional(),
});

/** `all` adds mail already read. */
export const inboxQuery = z.strictObject({
	all: queryBoolean.optional(),
});

export const inboxResponse = z.array(agentMessageSchema);
