import { routes } from "@uruk/contract";
import type { Managers } from "../app.js";
import type { Mount } from "../mount.js";

export function planningRoutes(mount: Mount, m: Managers): void {
	mount(routes.listFeatures, ({ query }) =>
		m.features.list({ roadmap: query.roadmap, statuses: query.status }),
	);
	mount(routes.createFeature, ({ body }) => m.features.create(body));
	mount(routes.getFeature, ({ params }) => m.features.get(params.ref));
	mount(routes.updateFeature, ({ params, body }) =>
		m.features.update(params.ref, body),
	);
	mount(routes.rankFeature, ({ params, body }) =>
		m.features.rank(params.ref, body),
	);

	mount(routes.listRoadmaps, ({ query }) =>
		m.roadmaps.list({ parent: query.parent, statuses: query.status }),
	);
	mount(routes.createRoadmap, ({ body }) => m.roadmaps.create(body));
	mount(routes.getRoadmap, ({ params }) => m.roadmaps.get(params.ref));
	mount(routes.updateRoadmap, ({ params, body }) =>
		m.roadmaps.update(params.ref, body),
	);
	mount(routes.rankRoadmap, ({ params, body }) =>
		m.roadmaps.rank(params.ref, body),
	);
}
