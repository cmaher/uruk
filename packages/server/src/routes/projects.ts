import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { event, RESET } from "../emits.js";
import type { Mount } from "../mount.js";

export function projectRoutes(mount: Mount, m: Managers): void {
	const project = () => (data: { key: string }) => event("project", [data.key]);
	const repos =
		({ params }: { params: { key: string } }) =>
		() =>
			event("project", [params.key]);

	mount(routes.listProjects, () => m.projects.list());
	mount(routes.createProject, ({ body }) => m.projects.add(body), project);
	mount(routes.getProject, ({ params }) => m.projects.get(params.key));
	// (Un)archiving changes which tickets unscoped queries match: refetch everything.
	mount(
		routes.updateProject,
		({ params, body }) => m.projects.update(params.key, body),
		({ body }) => (body.archived === undefined ? project() : () => RESET),
	);
	mount(routes.projectDeletion, ({ params }) =>
		m.projects.deletion(params.key),
	);
	// Tickets, edges and IDs vanish across projects: clients refetch everything.
	mount(
		routes.deleteProject,
		({ params }) => m.projects.delete(params.key),
		() => () => RESET,
	);
	// A new key re-keys every ticket ID in the project: clients refetch everything.
	mount(
		routes.renameProject,
		({ params, body }) => m.projects.rename(params.key, body.new_key),
		() => () => RESET,
	);
	mount(routes.resolveCwd, ({ query }) => m.projects.resolveCwd(query.cwd));

	mount(routes.listRepos, ({ params }) => m.repos.list(params.key));
	mount(
		routes.createRepo,
		({ params, body }) => m.repos.add(params.key, body),
		repos,
	);
	mount(
		routes.deleteRepo,
		({ params }) => m.repos.remove(params.key, params.name),
		repos,
	);
}
