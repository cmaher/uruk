import { routes } from "@uruk/contract";
import type { Hono } from "hono";
import type { Managers } from "../app.js";
import { mount } from "../mount.js";

export function planningRoutes(app: Hono, m: Managers): void {
	mount(app, routes.listFeatures, ({ query }) => m.features.list(query));
	mount(app, routes.createFeature, ({ body }) => m.features.create(body));
	mount(app, routes.getFeature, ({ params }) => m.features.get(params.ref));
	mount(app, routes.updateFeature, ({ params, body }) =>
		m.features.update(params.ref, body),
	);
	mount(app, routes.rankFeature, ({ params, body }) =>
		m.features.rank(params.ref, body),
	);

	mount(app, routes.listRoadmaps, ({ query }) => m.roadmaps.list(query));
	mount(app, routes.createRoadmap, ({ body }) => m.roadmaps.create(body));
	mount(app, routes.getRoadmap, ({ params }) => m.roadmaps.get(params.ref));
	mount(app, routes.updateRoadmap, ({ params, body }) =>
		m.roadmaps.update(params.ref, body),
	);
	mount(app, routes.rankRoadmap, ({ params, body }) =>
		m.roadmaps.rank(params.ref, body),
	);
}
