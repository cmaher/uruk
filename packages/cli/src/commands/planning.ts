import type { Feature, PlanStatus, Roadmap, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { rankBody } from "../options.js";
import { emit, table } from "../output.js";

/** Shared pieces of the feature and roadmap commands. */

export const STATUS_HELP =
	"backlog, planned, in_progress, completed or canceled";

export interface PlanCreateOpts {
	body?: string;
	status?: PlanStatus;
}

export interface PlanUpdateOpts extends PlanCreateOpts {
	title?: string;
}

/** `rank <id> --before|--after` for a plan item route. */
export function rankCommand(
	parent: Command,
	ctx: Ctx,
	what: string,
	route: typeof routes.rankFeature | typeof routes.rankRoadmap,
): void {
	parent
		.command("rank")
		.description(`Place a ${what} directly before or after a sibling`)
		.argument("<id>", `${what} ID`)
		.option("--before <id>", "sibling to place it before")
		.option("--after <id>", "sibling to place it after")
		.action(async (id: string, opts: { before?: string; after?: string }) => {
			const reply = await ctx.client.call(route, {
				params: { ref: id },
				body: rankBody(opts),
			});
			emit(ctx.format(), reply, () => `Ranked ${id}`);
		});
}

/** `status n, …` for the non-zero counts, or `none`. */
export function counts(record: Partial<Record<string, number>>): string {
	const parts = Object.entries(record)
		.filter(([, n]) => n)
		.map(([status, n]) => `${status} ${n}`);
	return parts.length ? parts.join(", ") : "none";
}

/** `closed/total` from ticket counts. */
export function ticketProgress(c: Feature["ticket_counts"]): string {
	const total = Object.values(c).reduce((sum, n) => sum + n, 0);
	return `${c.closed ?? 0}/${total}`;
}

export function featureTable(features: readonly Feature[]): string {
	if (features.length === 0) return "No features found.";
	return table(
		["ID", "STATUS", "ROADMAP", "TICKETS", "TITLE"],
		features.map((f) => [
			f.id,
			f.status,
			f.roadmap ?? "",
			ticketProgress(f.ticket_counts),
			f.title,
		]),
	);
}

export function roadmapTable(roadmaps: readonly Roadmap[]): string {
	if (roadmaps.length === 0) return "No roadmaps found.";
	return table(
		["ID", "STATUS", "PARENT", "TICKETS", "TITLE"],
		roadmaps.map((r) => [
			r.id,
			r.status,
			r.parent ?? "",
			ticketProgress(r.ticket_counts),
			r.title,
		]),
	);
}

/** Indents every line of `text` by `prefix`. */
export function indent(text: string, prefix = "  "): string {
	return text
		.split("\n")
		.map((line) => (line ? prefix + line : line))
		.join("\n");
}
