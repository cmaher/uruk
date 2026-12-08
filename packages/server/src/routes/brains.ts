import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import type { Mount } from "../mount.js";

export function brainRoutes(mount: Mount, m: Managers): void {
	mount(routes.listBrains, () => m.brains.list());
	mount(routes.createBrain, ({ body }) => m.brains.add(body));
	mount(routes.getBrain, ({ params }) => m.brains.get(params.name));
	mount(routes.updateBrain, ({ params, body }) =>
		m.brains.update(params.name, body),
	);
	mount(routes.resolveBrain, ({ query }) =>
		m.brains.resolveForRoot(query.root),
	);
	mount(routes.deleteBrain, ({ params }) => m.brains.remove(params.name));
	mount(routes.reindexBrains, ({ body }) =>
		body.brain === undefined
			? m.brainIndex.reindexAll()
			: [m.brainIndex.reindex(body.brain)],
	);
	mount(routes.searchBrains, ({ query: { q, ...rest } }) =>
		m.brainIndex.search({ query: q, ...rest }),
	);
}
