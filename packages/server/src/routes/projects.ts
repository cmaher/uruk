import { routes } from "@uruk/contract";
import { UrukError } from "@uruk/core";
import type { Hono } from "hono";
import type { Managers } from "../app.js";
import { mount } from "../mount.js";

export function projectRoutes(app: Hono, m: Managers): void {
	mount(app, routes.listProjects, () => m.projects.list());
	mount(app, routes.createProject, ({ body }) => m.projects.add(body));
	mount(app, routes.getProject, ({ params }) => m.projects.get(params.key));
	mount(app, routes.updateProject, ({ params, body }) =>
		m.projects.update(params.key, body),
	);
	mount(app, routes.renameProject, ({ params, body }) =>
		m.projects.rename(params.key, body.new_key),
	);
	mount(app, routes.resolveCwd, ({ query }) =>
		m.projects.resolveCwd(query.cwd),
	);

	mount(app, routes.listRepos, ({ params }) => m.repos.list(params.key));
	mount(app, routes.createRepo, ({ params, body }) =>
		m.repos.add(params.key, body),
	);
	mount(app, routes.deleteRepo, ({ params }) => {
		const repo = m.repos.list(params.key).find((r) => r.name === params.name);
		if (!repo) {
			throw new UrukError(
				"not_found",
				`repo ${params.name} not found in project ${params.key}`,
			);
		}
		m.repos.remove(params.key, params.name);
		return repo;
	});
}
