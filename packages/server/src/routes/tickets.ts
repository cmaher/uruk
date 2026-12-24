import { routes } from "@uruk/contract";
import { type Managers, parseTicketQuery, UrukError } from "@uruk/core";
import { event, lineages, ticketEvent } from "../emits.js";
import type { Mount } from "../mount.js";

export function ticketRoutes(mount: Mount, m: Managers): void {
	mount(
		routes.createTicket,
		({ body }) => m.tickets.get(m.tickets.create(body).id),
		() => (data) => ticketEvent(m, data.id),
	);
	mount(routes.listTickets, ({ query }) => m.tickets.list(query));
	mount(routes.queryTickets, ({ query: { q, limit, offset } }) =>
		m.tickets.query(parseTicketQuery(q ?? ""), { limit, offset }),
	);
	mount(routes.getTicket, ({ params }) => m.tickets.get(params.ref));
	mount(
		routes.updateTicket,
		({ params, body: { session_id, no_worker, ...body } }) => {
			checkWorkerFlags({ worker: body.worker, no_worker });
			if (
				(body.worker !== undefined || no_worker) &&
				(session_id === undefined || body.status !== "in_progress")
			) {
				throw new UrukError(
					"invalid_argument",
					"worker and no_worker need session_id and status in_progress",
				);
			}
			return m.tickets.get(
				m.tickets.update(params.ref, {
					...body,
					sessionId: session_id,
					noWorker: no_worker,
				}).id,
			);
		},
		// Before and after: a parent change touches the old and new chains.
		({ params }) => {
			const before = lineages(m, [params.ref]);
			return (data) => event("ticket", [...before, ...lineages(m, [data.id])]);
		},
	);
	mount(
		routes.moveTicket,
		({ params, body }) =>
			m.tickets.move(params.ref, body.project, { children: body.children }),
		({ params }) => {
			const before = lineages(m, [params.ref]);
			return ({ moved }) => {
				const to = moved.map((t) => t.to);
				return event("ticket", [
					...before,
					...moved.map((t) => t.from),
					...lineages(m, to),
					// They show the moved tickets' IDs: children left behind
					// (children:false) and both ends of every block or link.
					...to.flatMap((id) => [
						...m.tickets.list({ parent: id, all: true }).map((c) => c.id),
						...m.tickets.get(id).edges.map((e) => e.other),
					]),
				]);
			};
		},
	);
	mount(
		routes.claimTicket,
		({ params, body }) => {
			checkWorkerFlags(body);
			return m.tickets.get(
				m.tickets.claim(params.ref, body.session_id, {
					force: body.force,
					worker: body.worker,
					noWorker: body.no_worker,
				}).id,
			);
		},
		({ params }) =>
			() =>
				ticketEvent(m, params.ref),
	);
	mount(
		routes.releaseTicket,
		({ params, body }) => {
			const released = m.tickets.release(params.ref, body.session_id);
			return { released, ticket: m.tickets.get(params.ref) };
		},
		({ params }) =>
			({ released }) =>
				released ? ticketEvent(m, params.ref) : [],
	);
	mount(
		routes.rankTicket,
		({ params, body }) => m.tickets.get(m.tickets.rank(params.ref, body).id),
		() => (data) => ticketEvent(m, data.id),
	);
}

/** `worker` and `no_worker` together (wire names; core words it with its own). */
function checkWorkerFlags(body: {
	worker?: string | undefined;
	no_worker?: true | undefined;
}): void {
	if (body.worker !== undefined && body.no_worker) {
		throw new UrukError(
			"invalid_argument",
			"worker and no_worker are mutually exclusive",
		);
	}
}
