import { routes } from "@uruk/contract";
import { type Managers, parseTicketQuery } from "@uruk/core";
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
		({ params, body }) => m.tickets.get(m.tickets.update(params.ref, body).id),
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
			return ({ moved }) =>
				event("ticket", [
					...before,
					...moved.map((t) => t.from),
					...lineages(
						m,
						moved.map((t) => t.to),
					),
				]);
		},
	);
	mount(
		routes.rankTicket,
		({ params, body }) => m.tickets.get(m.tickets.rank(params.ref, body).id),
		() => (data) => ticketEvent(m, data.id),
	);
}
