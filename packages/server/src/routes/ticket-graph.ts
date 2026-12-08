import { routes } from "@uruk/contract";
import type { Hono } from "hono";
import type { Managers } from "../app.js";
import { mount } from "../mount.js";

/** Meta, activities, block/link edges and ready: everything hanging off one ticket. */
export function ticketGraphRoutes(app: Hono, m: Managers): void {
	mount(app, routes.setMeta, ({ params, body }) => {
		m.meta.set(params.ref, params.key, body.value);
		return m.tickets.get(params.ref);
	});
	mount(app, routes.deleteMeta, ({ params }) => {
		m.meta.delete(params.ref, params.key);
		return m.tickets.get(params.ref);
	});

	mount(app, routes.listActivities, ({ params, query }) =>
		m.activities.list(params.ref, query.author),
	);
	mount(app, routes.addActivity, ({ params, body }) =>
		m.activities.add(params.ref, body),
	);

	mount(app, routes.addBlock, ({ params }) => {
		m.graph.addBlock(params.ref, params.blockerRef);
		return m.tickets.get(params.ref);
	});
	mount(app, routes.removeBlock, ({ params }) => {
		m.graph.removeBlock(params.ref, params.blockerRef);
		return m.tickets.get(params.ref);
	});
	mount(app, routes.addLink, ({ params }) => {
		m.graph.addLink(params.ref, params.otherRef);
		return m.tickets.get(params.ref);
	});
	mount(app, routes.removeLink, ({ params }) => {
		m.graph.removeLink(params.ref, params.otherRef);
		return m.tickets.get(params.ref);
	});

	mount(app, routes.readyTickets, ({ params }) => m.ready.ready(params.ref));
}
