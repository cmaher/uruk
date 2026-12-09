import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { event } from "../emits.js";
import type { Mount } from "../mount.js";

export function viewRoutes(mount: Mount, m: Managers): void {
	const view = () => (data: { id: string }) => event("view", [data.id]);

	mount(routes.listViews, () => m.views.list());
	mount(routes.createView, ({ body }) => m.views.create(body), view);
	mount(routes.getView, ({ params }) => m.views.get(params.ref));
	mount(
		routes.updateView,
		({ params, body }) => m.views.update(params.ref, body),
		view,
	);
	mount(
		routes.deleteView,
		({ params }) => {
			const deleted = m.views.get(params.ref);
			m.views.delete(params.ref);
			return deleted;
		},
		view,
	);
	mount(
		routes.rankView,
		({ params, body }) => m.views.rank(params.ref, body),
		view,
	);
}
