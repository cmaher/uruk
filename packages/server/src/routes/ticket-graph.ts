import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import type { Mount } from "../mount.js";

/** Meta, activities, block/link edges and ready: everything hanging off one ticket. */
export function ticketGraphRoutes(mount: Mount, m: Managers): void {
	mount(routes.setMeta, ({ params, body }) => {
		m.meta.set(params.ref, params.key, body.value);
		return m.tickets.get(params.ref);
	});
	mount(routes.deleteMeta, ({ params }) => {
		m.meta.delete(params.ref, params.key);
		return m.tickets.get(params.ref);
	});

	mount(routes.listActivities, ({ params, query }) =>
		m.activities.list(params.ref, query.author),
	);
	mount(routes.addActivity, ({ params, body }) =>
		m.activities.add(params.ref, body),
	);

	mount(routes.addBlock, ({ params }) => {
		m.graph.addBlock(params.ref, params.blockerRef);
		return m.tickets.get(params.ref);
	});
	mount(routes.removeBlock, ({ params }) => {
		m.graph.removeBlock(params.ref, params.blockerRef);
		return m.tickets.get(params.ref);
	});
	mount(routes.addLink, ({ params }) => {
		m.graph.addLink(params.ref, params.otherRef);
		return m.tickets.get(params.ref);
	});
	mount(routes.removeLink, ({ params }) => {
		m.graph.removeLink(params.ref, params.otherRef);
		return m.tickets.get(params.ref);
	});

	mount(routes.readyTickets, ({ params }) => m.ready.ready(params.ref));
}
