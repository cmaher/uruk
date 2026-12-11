import { routes, type AgentSession as WireSession } from "@uruk/contract";
import { type Managers, UrukError } from "@uruk/core";
import { event, lineages } from "../emits.js";
import type { Mount } from "../mount.js";

type CoreSession = Omit<WireSession, "claims">;

/** Agent sessions (register, heartbeat, end, list, pid lookup) and work streams. */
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
	// Before the `:id` routes, so `by-pid` is never read as an id.
	mount(routes.sessionByPid, ({ query }) => {
		const session = m.sessions.findByPid(query.host, query.pid);
		return session ? withClaims(session) : null;
	});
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
		routes.heartbeatSession,
		({ params }) => {
			const id = sessionId(params.id);
			const { revived } = m.sessions.heartbeat(id);
			return { revived, claims: m.claims.held(id) };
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
	mount(
		routes.endSession,
		({ params }) => withClaims(m.sessions.end(sessionId(params.id))),
		({ params }) => {
			const before = heldIds(sessionId(params.id));
			return () => event("ticket", lineages(m, before));
		},
	);
	mount(routes.listStreams, ({ query }) => {
		const { streams, idle } = m.streams.list({ project: query.project });
		return { streams, idle: idle.map((s) => ({ ...s, claims: [] })) };
	});
}

/** A session id path parameter. */
function sessionId(param: string): number {
	if (!/^\d+$/.test(param) || !Number.isSafeInteger(Number(param))) {
		throw new UrukError("invalid_argument", `bad session id: ${param}`);
	}
	return Number(param);
}
