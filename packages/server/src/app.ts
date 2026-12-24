import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { Hono } from "hono";
import { ChangeHub } from "./changes.js";
import { handleError, handleNotFound } from "./errors.js";
import { type AppEnv, requestGuard } from "./guard.js";
import { type MountOptions, mounter } from "./mount.js";
import { agentRoutes } from "./routes/agents.js";
import { brainRoutes } from "./routes/brains.js";
import { dreamRoutes } from "./routes/dream.js";
import { eventRoutes } from "./routes/events.js";
import { ideaRoutes } from "./routes/ideas.js";
import { importRoutes } from "./routes/import.js";
import { planningRoutes } from "./routes/planning.js";
import { projectRoutes } from "./routes/projects.js";
import { queueRoutes } from "./routes/queues.js";
import { settingsRoutes } from "./routes/settings.js";
import { ticketGraphRoutes } from "./routes/ticket-graph.js";
import { ticketRoutes } from "./routes/tickets.js";
import { viewRoutes } from "./routes/views.js";
import { DEFAULT_WEB_DIST, staticRoutes } from "./static.js";

export interface AppOptions extends Partial<MountOptions> {
	/** Built SPA directory (default `packages/web/dist`). */
	webDist?: string;
	/** Live-update heartbeat interval (default 25s; tests shorten it). */
	heartbeatMs?: number;
}

/**
 * The one app served on both listeners, with no authentication. The request
 * guard is always mounted; only requests the socket listener tags with
 * `SOCKET_ENV` skip it.
 */
export function createApp(
	managers: Managers,
	options: AppOptions = {},
): Hono<AppEnv> {
	const app = new Hono<AppEnv>();
	app.onError(handleError);
	app.notFound(handleNotFound);
	app.use(requestGuard);
	const hub = options.hub ?? new ChangeHub();
	const mount = mounter(app, { ...options, hub });
	eventRoutes(app, hub, options.heartbeatMs);
	mount(routes.health, () => ({ status: "ok" as const }));
	projectRoutes(mount, managers);
	brainRoutes(mount, managers);
	dreamRoutes(mount, managers);
	ticketRoutes(mount, managers);
	ticketGraphRoutes(mount, managers);
	agentRoutes(mount, managers);
	planningRoutes(mount, managers);
	ideaRoutes(mount, managers);
	importRoutes(app, mount, managers);
	viewRoutes(mount, managers);
	queueRoutes(mount, managers);
	settingsRoutes(mount, managers);
	staticRoutes(app, options.webDist ?? DEFAULT_WEB_DIST);
	return app;
}
