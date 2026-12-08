import { routes } from "@uruk/contract";
import type { Hono } from "hono";
import type { Managers } from "../app.js";
import { mount } from "../mount.js";

export function ticketRoutes(app: Hono, m: Managers): void {
	mount(app, routes.createTicket, ({ body }) =>
		m.tickets.get(m.tickets.create(body).id),
	);
	mount(app, routes.listTickets, ({ query }) =>
		m.tickets.list({
			projects: query.project,
			statuses: query.status === undefined ? undefined : [query.status],
			type: query.type,
			feature: query.feature,
			parent: query.parent,
			tree: query.tree,
			all: query.all,
		}),
	);
	mount(app, routes.getTicket, ({ params }) => m.tickets.get(params.ref));
	mount(app, routes.updateTicket, ({ params, body }) =>
		m.tickets.get(m.tickets.update(params.ref, body).id),
	);
	mount(app, routes.moveTicket, ({ params, body }) =>
		m.tickets.move(params.ref, body.project, { children: body.children }),
	);
	mount(app, routes.rankTicket, ({ params, body }) =>
		m.tickets.get(m.tickets.rank(params.ref, body).id),
	);
}
