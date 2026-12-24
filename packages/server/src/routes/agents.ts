import {
	routes,
	type AgentSession as WireSession,
	type AgentWorker as WireWorker,
} from "@uruk/contract";
import { type AgentWorker, type Managers, UrukError } from "@uruk/core";
import { event, lineages, ticketEvent } from "../emits.js";
import { type Mount, NO_CHANGES } from "../mount.js";

type CoreSession = Omit<WireSession, "claims">;

/** Agent sessions (register, heartbeat, end, list), their mail and work streams. */
export function agentRoutes(mount: Mount, m: Managers): void {
	const withClaims = (session: CoreSession): WireSession => ({
		...session,
		claims: m.claims.held(session.id),
	});
	const heldIds = (sessionId?: number) =>
		m.claims.held(sessionId).map((t) => t.id);

	mount(routes.listSessions, ({ query }) =>
		m.sessions
			.list({ includeStale: query.all, host: query.host })
			.map(withClaims),
	);
	mount(
		routes.registerSession,
		({ body }) =>
			withClaims(
				m.sessions.register({
					harness: body.harness,
					harnessSessionId: body.harness_session_id,
					host: body.host,
					pid: body.pid,
					cwd: body.cwd,
					repo: body.repo,
					branch: body.branch,
					rexBlock: body.rex_block,
					rexServer: body.rex_server,
				}),
			),
		// Re-registering revives the session's claims; pruning releases others'.
		() => {
			const before = heldIds();
			return (data) => {
				const after = new Set(heldIds());
				const released = before.filter((id) => !after.has(id));
				return event("ticket", lineages(m, [...released, ...heldIds(data.id)]));
			};
		},
	);
	mount(
		routes.turnEndSession,
		({ params }) => withClaims(m.sessions.turnEnd(sessionId(params.id))),
		NO_CHANGES,
	);
	mount(
		routes.heartbeatSession,
		({ params }) => {
			const id = sessionId(params.id);
			const { revived } = m.sessions.heartbeat(id);
			const { messages, more } = m.messages.take(id);
			return {
				revived,
				claims: m.claims.held(id),
				messages: messages.map((msg) => ({
					from: msg.from,
					ticket: msg.to_ticket,
					body: msg.body,
				})),
				more,
			};
		},
		// Only a revival changes what clients show (the claims stop being stale).
		() => (data) =>
			data.revived
				? event(
						"ticket",
						lineages(
							m,
							data.claims.map((t) => t.id),
						),
					)
				: [],
	);
	// Binding changes what the queue's clients show for the session's queue.
	mount(
		routes.bindSessionQueue,
		({ params, body }) =>
			withClaims(m.queues.bind(sessionId(params.id), body.queue)),
		({ params }) => {
			const before = m.sessions.get(sessionId(params.id)).queue;
			return (data) =>
				event(
					"queue",
					[data.queue ?? before].filter((q) => q !== null),
				);
		},
	);
	mount(
		routes.endSession,
		({ params }) => withClaims(m.sessions.end(sessionId(params.id))),
		({ params }) => {
			const before = heldIds(sessionId(params.id));
			return () => event("ticket", lineages(m, before));
		},
	);
	// A worker's start or end changes the "Held by" line of every ticket the session holds.
	const heldChange = ({ params }: { params: { id: string } }) => {
		const before = heldIds(sessionId(params.id));
		return () => ticketEvent(m, ...before);
	};
	mount(
		routes.startWorker,
		({ params, body }) =>
			toWire(
				m.workers.start(sessionId(params.id), {
					name: body.name,
					harnessAgentId: body.harness_agent_id,
					agentType: body.agent_type,
				}),
			),
		heldChange,
	);
	mount(
		routes.beatWorker,
		({ params }) => toWire(m.workers.beat(sessionId(params.id), params.worker)),
		NO_CHANGES,
	);
	mount(
		routes.endWorker,
		({ params }) => toWire(m.workers.end(sessionId(params.id), params.worker)),
		heldChange,
	);
	mount(routes.listWorkers, ({ query }) =>
		m.workers.list({ quiet: query.quiet, all: query.all }).map((w) => ({
			...toWire(w),
			session: w.session,
			session_name: w.session_name,
		})),
	);
	mount(routes.sessionInbox, ({ params, query }) =>
		m.messages.inbox(sessionId(params.id), { all: query.all }),
	);
	mount(
		routes.sendMessage,
		({ body }) => {
			const to = SESSION_NAME.exec(body.to);
			if (!to && body.to.includes("@")) {
				throw new UrukError(
					"invalid_argument",
					`bad session name ${body.to}: expected <harness>@<host>#<id>`,
				);
			}
			const { message, wake } = m.messages.sendWaking(
				{
					from: body.from_session_id,
					...(to
						? { toSession: namedSession(m, body.to, Number(to[1])) }
						: { toTicket: m.tickets.resolve(body.to) }),
					body: body.body,
				},
				body.wake?.host,
			);
			return { ...message, wake };
		},
		// No client shows mail.
		NO_CHANGES,
	);
	mount(routes.listStreams, ({ query }) => {
		const { streams, idle } = m.streams.list({ project: query.project });
		return { streams, idle: idle.map((s) => ({ ...s, claims: [] })) };
	});
}

/** The wire shape of a worker: no internal ids. */
function toWire(w: AgentWorker): WireWorker {
	return {
		name: w.name,
		agent_type: w.agent_type,
		harness_agent_id: w.harness_agent_id,
		started_at: w.started_at,
		last_seen_at: w.last_seen_at,
		ended_at: w.ended_at,
		quiet: w.quiet,
	};
}

/** A session id path parameter. */
function sessionId(param: string): number {
	if (!/^\d+$/.test(param) || !Number.isSafeInteger(Number(param))) {
		throw new UrukError("invalid_argument", `bad session id: ${param}`);
	}
	return Number(param);
}

/** `<harness>@<host>#<id>`; anything else is a ticket ref. */
const SESSION_NAME = /^[^@#\s]+@[^@#\s]+#(\d+)$/;

/** The id of the session named `name`; not_found when the id is another session's. */
function namedSession(m: Managers, name: string, id: number): number {
	if (!Number.isSafeInteger(id) || m.sessions.get(id).name !== name) {
		throw new UrukError("not_found", `session ${name} not found`);
	}
	return id;
}
