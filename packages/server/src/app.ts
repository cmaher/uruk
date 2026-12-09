import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { Hono } from "hono";
import { type AppEnv, authMiddleware, loginRoute } from "./auth.js";
import { handleError, handleNotFound } from "./errors.js";
import { type MountOptions, mounter } from "./mount.js";
import { brainRoutes } from "./routes/brains.js";
import { importRoutes } from "./routes/import.js";
import { planningRoutes } from "./routes/planning.js";
import { projectRoutes } from "./routes/projects.js";
import { ticketGraphRoutes } from "./routes/ticket-graph.js";
import { ticketRoutes } from "./routes/tickets.js";
import { DEFAULT_WEB_DIST, staticRoutes } from "./static.js";

export interface AppOptions extends MountOptions {
	/** Token file checked by the auth middleware on every non-socket request. */
	tokenPath: string;
	/** Built SPA directory (default `packages/web/dist`). */
	webDist?: string;
}

/**
 * The one app served on both listeners. Auth is always mounted; only requests
 * the socket listener tags with `SOCKET_ENV` skip it.
 */
export function createApp(
	managers: Managers,
	options: AppOptions,
): Hono<AppEnv> {
	const app = new Hono<AppEnv>();
	app.onError(handleError);
	app.notFound(handleNotFound);
	app.use(authMiddleware(options));
	loginRoute(app, options);
	const mount = mounter(app, options);
	mount(routes.health, () => ({ status: "ok" as const }));
	projectRoutes(mount, managers);
	brainRoutes(mount, managers);
	ticketRoutes(mount, managers);
	ticketGraphRoutes(mount, managers);
	planningRoutes(mount, managers);
	importRoutes(app, mount, managers);
	staticRoutes(app, options.webDist ?? DEFAULT_WEB_DIST);
	return app;
}
