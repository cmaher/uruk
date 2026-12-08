import {
	type Feature,
	PLAN_STATUSES,
	routes,
	type TicketListItem,
} from "@uruk/contract";
import { type Command, Option } from "commander";
import type { Ctx } from "../context.js";
import { clearable, exclusive, nonEmpty, requireChange } from "../options.js";
import { emit, fields, table } from "../output.js";
import {
	counts,
	featureTable,
	indent,
	type PlanCreateOpts,
	type PlanUpdateOpts,
	rankCommand,
	STATUS_HELP,
} from "./planning.js";

export function registerFeature(program: Command, ctx: Ctx): void {
	const feature = program
		.command("feature")
		.description("Manage features (groups of tickets across projects)");
	const status = () =>
		new Option("--status <status>", STATUS_HELP).choices(PLAN_STATUSES);

	feature
		.command("create")
		.description("Create a feature; prints its ID")
		.argument("<title>", "feature title")
		.option("--body <text>", "feature body")
		.addOption(status())
		.option("--roadmap <id>", "roadmap ID (R-n)")
		.action(
			async (title: string, opts: PlanCreateOpts & { roadmap?: string }) => {
				const reply = await ctx.client.call(routes.createFeature, {
					body: { title, ...opts },
				});
				emit(ctx.format(), reply, (f) => `Created ${f.id}`);
			},
		);

	feature
		.command("show")
		.description("Show a feature with its tickets, grouped by project")
		.argument("<id>", "feature ID (F-n)")
		.action(async (id: string) => {
			const reply = await ctx.client.call(routes.getFeature, {
				params: { ref: id },
			});
			if (ctx.format() === "json") return emit("json", reply, () => "");
			const { data: tickets } = await ctx.client.call(routes.listTickets, {
				query: { feature: reply.data.id, all: "true" },
			});
			emit("text", reply, (f) => formatFeature(f, tickets));
		});

	feature
		.command("list")
		.description("List features")
		.option("--roadmap <id>", "only features in this roadmap")
		.option("--status <list>", `comma-separated: ${STATUS_HELP}`, nonEmpty)
		.action(async (opts: { roadmap?: string; status?: string }) => {
			const reply = await ctx.client.call(routes.listFeatures, {
				query: opts,
			});
			emit(ctx.format(), reply, featureTable);
		});

	exclusive(
		feature
			.command("update")
			.description("Update a feature's fields")
			.argument("<id>", "feature ID")
			.option("--title <title>", "new title")
			.option("--body <text>", "new body")
			.addOption(status())
			.option("--roadmap <id>", "move into this roadmap")
			.option("--no-roadmap", "remove from its roadmap"),
		"roadmap",
		"no-roadmap",
	).action(
		async (id: string, opts: PlanUpdateOpts & { roadmap?: string | false }) => {
			const reply = await ctx.client.call(routes.updateFeature, {
				params: { ref: id },
				body: requireChange({ ...opts, roadmap: clearable(opts.roadmap) }),
			});
			emit(ctx.format(), reply, (f) => `Updated ${f.id}`);
		},
	);

	rankCommand(feature, ctx, "feature", routes.rankFeature);
}

function formatFeature(f: Feature, tickets: readonly TicketListItem[]): string {
	const sections = [
		fields([
			["ID", f.id],
			["Title", f.title],
			["Status", f.status],
			["Roadmap", f.roadmap],
			["Tickets", counts(f.ticket_counts)],
			["Created", f.created_at],
			["Updated", f.updated_at],
		]),
	];
	if (f.body) sections.push(f.body);
	const projects = [...new Set(tickets.map((t) => t.project))].sort();
	for (const project of projects) {
		const rows = tickets
			.filter((t) => t.project === project)
			.map((t) => [t.id, t.type, t.status, String(t.priority), t.title]);
		sections.push(
			`${project}:\n${indent(table(["ID", "TYPE", "STATUS", "PRI", "TITLE"], rows))}`,
		);
	}
	return sections.join("\n\n");
}
