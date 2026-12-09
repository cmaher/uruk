import { routes } from "@uruk/contract";
import type { Managers } from "@uruk/core";
import { type Mount, NO_CHANGES } from "../mount.js";

/** Link candidates and dream-run bookkeeping; dream itself never runs in the server. */
export function dreamRoutes(mount: Mount, m: Managers): void {
	mount(routes.brainLinks, ({ params }) => {
		m.brainIndex.ensureFresh(params.name);
		return m.brainLinks.candidates(params.name);
	});
	mount(routes.listDreamRuns, ({ params }) => m.dreamRuns.list(params.name));
	mount(
		routes.startDreamRun,
		({ params, body }) => m.dreamRuns.start(params.name, body.rex_block),
		NO_CHANGES,
	);
	mount(
		routes.finishDreamRun,
		({ params, body }) => m.dreamRuns.finish(params.name, body.outcome),
		NO_CHANGES,
	);
}
