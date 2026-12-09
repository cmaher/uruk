import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { UrukError } from "@uruk/core";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RESET } from "../emits.js";
import type { AppEnv } from "../guard.js";
import type { Mount } from "../mount.js";

/** Largest `ur ticket export` accepted (bytes). */
export const IMPORT_MAX_BYTES = 100 * 1024 * 1024;

export function importRoutes(
	app: Hono<AppEnv>,
	mount: Mount,
	m: Managers,
): void {
	app.use(
		routes.importUr.path,
		bodyLimit({
			maxSize: IMPORT_MAX_BYTES,
			onError: () => {
				throw new UrukError(
					"invalid_argument",
					`import body exceeds ${IMPORT_MAX_BYTES / 1024 / 1024} MB`,
				);
			},
		}),
	);
	mount(
		routes.importUr,
		({ body }) => m.importer.importUr(body),
		() => () => RESET,
	);
}
