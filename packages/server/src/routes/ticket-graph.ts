import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { ticketEvent } from "../emits.js";
import type { Mount } from "../mount.js";

/** Meta, activities, block/link edges and ready: everything hanging off one ticket. */
export function ticketGraphRoutes(mount: Mount, m: Managers): void {
	/** The ticket named by `:ref`, with its ancestors. */
	const touched =
		({ params }: { params: { ref: string } }) =>
		() =>
			ticketEvent(m, params.ref);

	mount(
		routes.setMeta,
		({ params, body }) => {
			m.meta.set(params.ref, params.key, body.value);
			return m.tickets.get(params.ref);
		},
		touched,
	);
	mount(
		routes.deleteMeta,
		({ params }) => {
			m.meta.delete(params.ref, params.key);
			return m.tickets.get(params.ref);
		},
		touched,
	);

	mount(routes.listActivities, ({ params, query }) =>
		m.activities.list(params.ref, query.author),
	);
	mount(
		routes.addActivity,
		({ params, body }) => m.activities.add(params.ref, body),
		touched,
	);

	// Edges: both ends, with their ancestors.
	const blocker =
		({ params }: { params: { ref: string; blockerRef: string } }) =>
		() =>
			ticketEvent(m, params.ref, params.blockerRef);
	const linked =
		({ params }: { params: { ref: string; otherRef: string } }) =>
		() =>
			ticketEvent(m, params.ref, params.otherRef);
	mount(
		routes.addBlock,
		({ params }) => {
			m.graph.addBlock(params.ref, params.blockerRef);
			return m.tickets.get(params.ref);
		},
		blocker,
	);
	mount(
		routes.removeBlock,
		({ params }) => {
			m.graph.removeBlock(params.ref, params.blockerRef);
			return m.tickets.get(params.ref);
		},
		blocker,
	);
	mount(
		routes.addLink,
		({ params }) => {
			m.graph.addLink(params.ref, params.otherRef);
			return m.tickets.get(params.ref);
		},
		linked,
	);
	mount(
		routes.removeLink,
		({ params }) => {
			m.graph.removeLink(params.ref, params.otherRef);
			return m.tickets.get(params.ref);
		},
		linked,
	);

	mount(routes.readyTickets, ({ params }) => m.ready.ready(params.ref));
}
