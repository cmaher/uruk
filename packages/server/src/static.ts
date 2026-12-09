import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";
import { type AppEnv, isApiPath } from "./guard.js";

/** `packages/web/dist`, from both `src/` (tests) and `dist/` (built). */
export const DEFAULT_WEB_DIST = fileURLToPath(
	new URL("../../web/dist", import.meta.url),
);

const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * Serves the built SPA from `dist` for every GET outside `/api`: Vite's
 * content-hashed `/assets/*` cache forever, everything else (index.html) is
 * `no-cache`, and an unknown path gets index.html (SPA fallback). Unknown
 * `/api/*` paths fall through to the 404 envelope. When the build is missing
 * the UI answers 503. Must be registered after every other route.
 *
 * `serveStatic` refuses `..` segments, backslashes, repeated slashes and
 * percent-encoded paths, so only files inside `dist` are served.
 */
export function staticRoutes(app: Hono<AppEnv>, dist: string): void {
	const serveFile = serveStatic<AppEnv>({ root: dist });
	const serveIndex = serveStatic<AppEnv>({ root: dist, path: "index.html" });
	app.get("*", async (c, next) => {
		if (isApiPath(c.req.path)) return next();
		if (!existsSync(join(dist, "index.html"))) {
			return c.html(
				'<!doctype html><html><head><meta charset="utf-8"><title>uruk</title></head><body><h1>uruk web UI is not built</h1><p>Run <code>make install</code> in the uruk repo.</p></body></html>',
				503,
			);
		}
		const asset = c.req.path.startsWith("/assets/");
		c.header("Cache-Control", asset ? IMMUTABLE : "no-cache");
		let missing = false;
		const found = await serveFile(c, async () => {
			missing = true;
		});
		if (!missing && found) return found;
		if (asset) {
			c.header("Cache-Control", "no-store");
			return c.text("not found", 404);
		}
		const index = await serveIndex(c, next);
		return index ?? next();
	});
}
