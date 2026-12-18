/**
 * The `uruk ticket close` nudge: when a working stream of a checked-out brain still references
 * the closed ticket, the brain has something to consolidate. Computed here, from the local
 * brain's DREAM.md, because only the CLI reads brain files.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { routes } from "@uruk/contract";
import { dreamStreamsCiting } from "@uruk/dream";
import type { Ctx } from "./context.js";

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
	const cited = dreamStreamsCiting(brain.path, ticketId).length > 0;
	return cited
		? `brain ${brain.name} has streams ready to consolidate: run \`uruk dream start --brain ${brain.name}\``
		: null;
}
