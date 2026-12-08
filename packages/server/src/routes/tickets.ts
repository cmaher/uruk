import { routes } from "@uruk/contract";
import type { Managers } from "../app.js";
import type { Mount } from "../mount.js";

export function ticketRoutes(mount: Mount, m: Managers): void {
	mount(routes.createTicket, ({ body }) =>
		m.tickets.get(m.tickets.create(body).id),
	);
	mount(routes.listTickets, ({ query }) =>
		m.tickets.list({
			projects: query.project,
			statuses: query.status,
			type: query.type,
			feature: query.feature,
			parent: query.parent,
			tree: query.tree,
			all: query.all,
		}),
	);
	mount(routes.getTicket, ({ params }) => m.tickets.get(params.ref));
	mount(routes.updateTicket, ({ params, body }) =>
		m.tickets.get(m.tickets.update(params.ref, body).id),
	);
	mount(routes.moveTicket, ({ params, body }) =>
		m.tickets.move(params.ref, body.project, { children: body.children }),
	);
	mount(routes.rankTicket, ({ params, body }) =>
		m.tickets.get(m.tickets.rank(params.ref, body).id),
	);
}
