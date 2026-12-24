import { routes } from "@uruk/contract";
import type { Managers, QueuePlace } from "@uruk/core";
import { event } from "../emits.js";
import type { Mount } from "../mount.js";

/** The placement a body asks for; none means the end of the queue. */
function placeOf(body: {
	first?: true;
	before?: string;
	after?: string;
}): QueuePlace | undefined {
	if (body.first) return { first: true };
	if (body.before !== undefined) return { before: body.before };
	if (body.after !== undefined) return { after: body.after };
	return undefined;
}

/** Work queues; `:name` is a queue name or a session name. Mutations publish `queue` with the resolved name. */
export function queueRoutes(mount: Mount, m: Managers): void {
	const changed =
		(): (({
			params,
		}: {
			params: { name: string };
		}) => () => ReturnType<typeof event>) =>
		({ params }) => {
			const name = m.queues.resolveQueue(params.name);
			return () => event("queue", [name]);
		};

	mount(routes.listQueues, () => m.queues.names());
	mount(routes.listQueueItems, ({ params, query }) =>
		m.queues.list(params.name, { all: query.all }),
	);
	mount(routes.queueNext, ({ params }) => m.queues.next(params.name));
	mount(
		routes.addQueueItems,
		({ params, body }) =>
			m.queues.add(params.name, body.tickets, placeOf(body), {
				by: body.session,
				wakeHost: body.wake?.host,
			}),
		changed(),
	);
	mount(
		routes.removeQueueItem,
		({ params }) => {
			m.queues.remove(params.name, [params.ref]);
			return m.queues.list(params.name);
		},
		changed(),
	);
	mount(
		routes.rankQueueItem,
		({ params, body }) =>
			m.queues.move(params.name, params.ref, placeOf(body) as QueuePlace),
		changed(),
	);
}
