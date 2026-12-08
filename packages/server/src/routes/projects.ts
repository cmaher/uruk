import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import type { Mount } from "../mount.js";

export function projectRoutes(mount: Mount, m: Managers): void {
	mount(routes.listProjects, () => m.projects.list());
	mount(routes.createProject, ({ body }) => m.projects.add(body));
	mount(routes.getProject, ({ params }) => m.projects.get(params.key));
	mount(routes.updateProject, ({ params, body }) =>
		m.projects.update(params.key, body),
	);
	mount(routes.renameProject, ({ params, body }) =>
		m.projects.rename(params.key, body.new_key),
	);
	mount(routes.resolveCwd, ({ query }) => m.projects.resolveCwd(query.cwd));

	mount(routes.listRepos, ({ params }) => m.repos.list(params.key));
	mount(routes.createRepo, ({ params, body }) => m.repos.add(params.key, body));
	mount(routes.deleteRepo, ({ params }) =>
		m.repos.remove(params.key, params.name),
	);
}
