import { type Feature, routes, type TicketListItem } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import {
	clearable,
	exclusive,
	rankCommand,
	requireChange,
} from "../options.js";
import { emit, fields, table } from "../output.js";
import {
	counts,
	createProject,
	featureTable,
	flaggedProject,
	GENERAL_HELP,
	indent,
	listOptions,
	listPlace,
	MOVE_HELP,
	type PlanCreateOpts,
	type PlanListOpts,
	type PlanUpdateOpts,
	placeOptions,
	statusOption,
} from "./planning.js";

export function registerFeature(program: Command, ctx: Ctx): void {
	const feature = program
		.command("feature")
		.description("Manage features (groups of tickets across projects)");

	placeOptions(
		feature
			.command("create")
			.description("Create a feature; prints its ID")
			.argument("<title>", "feature title"),
		"project key (default: the roadmap's project, else the cwd's)",
		"create it in no project",
	)
		.option("--body <text>", "feature body")
		.addOption(statusOption())
		.option("--roadmap <id>", "roadmap ID (<project>-Rn or R-n)")
		.action(
			async (title: string, opts: PlanCreateOpts & { roadmap?: string }) => {
				const reply = await ctx.client.call(routes.createFeature, {
					body: {
						title,
						body: opts.body,
						status: opts.status,
						roadmap: opts.roadmap,
						project: await createProject(ctx, opts, opts.roadmap),
					},
				});
				emit(ctx.format(), reply, (f) => `Created ${f.id}`);
			},
		);

	feature
		.command("show")
		.description("Show a feature with its tickets, grouped by project")
		.argument("<id>", "feature ID (<project>-Fn or F-n)")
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

	listOptions(feature.command("list").description("List features"))
		.option("--roadmap <id>", "only features in this roadmap, from any project")
		.action(async (opts: PlanListOpts & { roadmap?: string }) => {
			const reply = await ctx.client.call(routes.listFeatures, {
				query: {
					roadmap: opts.roadmap,
					status: opts.status,
					...(await listPlace(ctx, opts, opts.roadmap)),
				},
			});
			emit(ctx.format(), reply, featureTable);
		});

	const update = feature
		.command("update")
		.description("Update a feature's fields")
		.argument("<id>", "feature ID")
		.option("--title <title>", "new title")
		.option("--body <text>", "new body")
		.addOption(statusOption())
		.option("--roadmap <id>", "move into this roadmap")
		.option("--no-roadmap", "remove from its roadmap");
	exclusive(update, "roadmap", "no-roadmap");
	placeOptions(update, MOVE_HELP, GENERAL_HELP).action(
		async (id: string, opts: PlanUpdateOpts & { roadmap?: string | false }) => {
			const reply = await ctx.client.call(routes.updateFeature, {
				params: { ref: id },
				body: requireChange({
					title: opts.title,
					body: opts.body,
					status: opts.status,
					roadmap: clearable(opts.roadmap),
					project: flaggedProject(opts),
				}),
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
			["Project", f.project ?? "general"],
			["Status", f.status],
			["Roadmap", f.roadmap],
			["Tickets", counts(f.ticket_counts)],
			["Idea", f.idea],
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
