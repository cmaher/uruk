import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { event, RESET } from "../emits.js";
import type { Mount } from "../mount.js";

export function ideaRoutes(mount: Mount, m: Managers): void {
	const idea = () => (data: { id: string }) => event("idea", [data.id]);

	mount(routes.listIdeas, ({ query }) => m.ideas.list(query));
	mount(routes.createIdea, ({ body }) => m.ideas.create(body), idea);
	mount(routes.getIdea, ({ params }) => m.ideas.get(params.ref));
	// A move re-keys the idea, whose ID the feature or roadmap it became shows.
	mount(
		routes.updateIdea,
		({ params, body }) => m.ideas.update(params.ref, body),
		({ body }) => (body.project === undefined ? idea() : () => RESET),
	);
	mount(routes.dropIdea, ({ params }) => m.ideas.drop(params.ref), idea);
	mount(routes.restoreIdea, ({ params }) => m.ideas.restore(params.ref), idea);
	mount(
		routes.promoteIdea,
		({ params, body }) => m.ideas.promote(params.ref, body),
		({ body }) =>
			({ id, promoted_to }) => [
				...event("idea", [id]),
				...event(body.to, promoted_to === null ? [] : [promoted_to]),
			],
	);
}
