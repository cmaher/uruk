import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { event } from "../emits.js";
import type { Mount } from "../mount.js";

export function settingsRoutes(mount: Mount, m: Managers): void {
	mount(routes.getSettings, () => m.settings.get());
	mount(
		routes.updateSettings,
		({ body }) => m.settings.update(body),
		({ body }) =>
			() =>
				event("settings", Object.keys(body)),
	);
}
