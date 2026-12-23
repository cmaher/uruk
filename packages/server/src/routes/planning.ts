import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { event, RESET } from "../emits.js";
import type { Mount } from "../mount.js";

export function planningRoutes(mount: Mount, m: Managers): void {
	const feature = () => (data: { id: string }) => event("feature", [data.id]);
	const roadmap = () => (data: { id: string }) => event("roadmap", [data.id]);

	mount(routes.listFeatures, ({ query }) => m.features.list(query));
	mount(routes.createFeature, ({ body }) => m.features.create(body), feature);
	mount(routes.getFeature, ({ params }) => m.features.get(params.ref));
	// A move re-keys the item, whose ID tickets, features and roadmaps show: clients refetch everything.
	mount(
		routes.updateFeature,
		({ params, body }) => m.features.update(params.ref, body),
		({ body }) => (body.project === undefined ? feature() : () => RESET),
	);
	mount(
		routes.rankFeature,
		({ params, body }) => m.features.rank(params.ref, body),
		feature,
	);

	mount(routes.listRoadmaps, ({ query }) => m.roadmaps.list(query));
	mount(routes.createRoadmap, ({ body }) => m.roadmaps.create(body), roadmap);
	mount(routes.getRoadmap, ({ params }) => m.roadmaps.get(params.ref));
	mount(
		routes.updateRoadmap,
		({ params, body }) => m.roadmaps.update(params.ref, body),
		({ body }) => (body.project === undefined ? roadmap() : () => RESET),
	);
	mount(
		routes.rankRoadmap,
		({ params, body }) => m.roadmaps.rank(params.ref, body),
		roadmap,
	);
}
