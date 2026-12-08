import { routes } from "@uruk/contract";
import {
	ActivityManager,
	type Db,
	FeatureManager,
	GraphManager,
	ImportManager,
	MetaManager,
	ProjectManager,
	ReadyManager,
	RepoManager,
	RoadmapManager,
	TicketManager,
} from "@uruk/core";
import { Hono } from "hono";
import { handleError, handleNotFound } from "./errors.js";
import { type MountOptions, mounter } from "./mount.js";
import { importRoutes } from "./routes/import.js";
import { planningRoutes } from "./routes/planning.js";
import { projectRoutes } from "./routes/projects.js";
import { ticketGraphRoutes } from "./routes/ticket-graph.js";
import { ticketRoutes } from "./routes/tickets.js";

export interface Managers {
	projects: ProjectManager;
	repos: RepoManager;
	tickets: TicketManager;
	graph: GraphManager;
	meta: MetaManager;
	activities: ActivityManager;
	ready: ReadyManager;
	features: FeatureManager;
	roadmaps: RoadmapManager;
	importer: ImportManager;
}

/** Wires every core manager over one DB handle. */
export function createManagers(db: Db): Managers {
	const projects = new ProjectManager(db);
	const repos = new RepoManager(db, projects);
	const tickets = new TicketManager(db, projects, repos);
	const roadmaps = new RoadmapManager(db);
	return {
		projects,
		repos,
		tickets,
		graph: new GraphManager(db, tickets),
		meta: new MetaManager(db, tickets),
		activities: new ActivityManager(db, tickets),
		ready: new ReadyManager(db, tickets),
		features: new FeatureManager(db, roadmaps),
		roadmaps,
		importer: new ImportManager(db, projects, tickets),
	};
}

export function createApp(
	managers: Managers,
	options: MountOptions = {},
): Hono {
	const app = new Hono();
	app.onError(handleError);
	app.notFound(handleNotFound);
	const mount = mounter(app, options);
	mount(routes.health, () => ({ status: "ok" as const }));
	projectRoutes(mount, managers);
	ticketRoutes(mount, managers);
	ticketGraphRoutes(mount, managers);
	planningRoutes(mount, managers);
	importRoutes(app, mount, managers);
	return app;
}
