/**
 * The `uruk ticket close` nudge: when a working stream of a checked-out brain still references
 * the closed ticket, the brain has something to consolidate. Computed here, from the local
 * brain's DREAM.md, because only the CLI reads brain files.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { routes } from "@uruk/contract";
import { dreamRefs } from "@uruk/dream";
import type { Ctx } from "./context.js";

/** The DREAM.md ref kind whose refs are uruk tickets. */
const TICKET_KIND = "ticket";

/**
 * The nudge line for closing `ticketId` of project `projectKey`, or null when its project has
 * no brain, the brain is not checked out here (or has no DREAM.md), or no active stream cites it.
 */
export async function closeNudge(
	ctx: Ctx,
	ticketId: string,
	projectKey: string,
): Promise<string | null> {
	if (ctx.target().kind === "remote") return null;
	const { data: project } = await ctx.client.call(routes.getProject, {
		params: { key: projectKey },
	});
	if (project.brain === null) return null;
	const { data: brain } = await ctx.client.call(routes.getBrain, {
		params: { name: project.brain },
	});
	if (
		!existsSync(join(brain.path, ".git")) ||
		!existsSync(join(brain.path, "DREAM.md"))
	) {
		return null;
	}
	const { streams } = dreamRefs(brain.path);
	const cited = Object.values(streams).some(
		(s) =>
			(s.status === null || s.status === "active") &&
			[...s.recorded_refs, ...s.discovered_refs].some(
				(r) => r.kind === TICKET_KIND && r.id === ticketId,
			),
	);
	return cited
		? `brain ${brain.name} has streams ready to consolidate: run \`uruk dream start --brain ${brain.name}\``
		: null;
}
