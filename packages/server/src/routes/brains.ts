import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { event, projectsUsingBrain } from "../emits.js";
import { type Mount, NO_CHANGES } from "../mount.js";

export function brainRoutes(mount: Mount, m: Managers): void {
	/** Projects show their brain's name and path: those using it before or after change. */
	const usingBrain =
		({ params }: { params: { name: string } }) =>
		(data: { name: string }) =>
			event("project", projectsUsingBrain(m, params.name, data.name));

	mount(routes.listBrains, () => m.brains.list());
	mount(routes.createBrain, ({ body }) => m.brains.add(body), NO_CHANGES);
	mount(routes.getBrain, ({ params }) => m.brains.get(params.name));
	mount(
		routes.updateBrain,
		({ params, body }) => m.brains.update(params.name, body),
		usingBrain,
	);
	mount(routes.resolveBrain, ({ query }) =>
		m.brains.resolveForRoot(query.root),
	);
	mount(
		routes.deleteBrain,
		({ params }) => m.brains.remove(params.name),
		({ params }) => {
			const users = projectsUsingBrain(m, params.name);
			return () => event("project", users);
		},
	);
	mount(
		routes.reindexBrains,
		({ body }) =>
			body.brain === undefined
				? m.brainIndex.reindexAll()
				: [m.brainIndex.reindex(body.brain)],
		NO_CHANGES,
	);
	mount(routes.searchBrains, ({ query: { q, ...rest } }) =>
		m.brainIndex.search({ query: q, ...rest }),
	);
}
