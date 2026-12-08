import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { Hono } from "hono";
import { handleError, handleNotFound } from "./errors.js";
import { type MountOptions, mounter } from "./mount.js";
import { brainRoutes } from "./routes/brains.js";
import { importRoutes } from "./routes/import.js";
import { planningRoutes } from "./routes/planning.js";
import { projectRoutes } from "./routes/projects.js";
import { ticketGraphRoutes } from "./routes/ticket-graph.js";
import { ticketRoutes } from "./routes/tickets.js";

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
	brainRoutes(mount, managers);
	ticketRoutes(mount, managers);
	ticketGraphRoutes(mount, managers);
	planningRoutes(mount, managers);
	importRoutes(app, mount, managers);
	return app;
}
