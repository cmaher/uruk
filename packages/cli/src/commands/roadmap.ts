import { type Feature, type Roadmap, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { exclusive, rankCommand, requireChange } from "../options.js";
import { emit, fields } from "../output.js";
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
	roadmapTable,
	statusOption,
} from "./planning.js";

export function registerRoadmap(program: Command, ctx: Ctx): void {
	const roadmap = program
		.command("roadmap")
		.description("Manage roadmaps (groups of features; can nest)");

	placeOptions(
		roadmap
			.command("create")
			.description("Create a roadmap; prints its ID")
			.argument("<title>", "roadmap title"),
		"project key (default: the parent's project, else the cwd's)",
		"create it in no project",
	)
		.option("--body <text>", "roadmap body")
		.addOption(statusOption())
		.option("--parent <id>", "parent roadmap ID (<project>-Rn or R-n)")
		.action(
			async (title: string, opts: PlanCreateOpts & { parent?: string }) => {
				const reply = await ctx.client.call(routes.createRoadmap, {
					body: {
						title,
						body: opts.body,
						status: opts.status,
						parent: opts.parent,
						project: await createProject(ctx, opts, opts.parent),
					},
				});
				emit(ctx.format(), reply, (r) => `Created ${r.id}`);
			},
		);

	roadmap
		.command("show")
		.description("Show a roadmap with its child roadmaps and features")
		.argument("<id>", "roadmap ID (<project>-Rn or R-n)")
		.action(async (id: string) => {
			const reply = await ctx.client.call(routes.getRoadmap, {
				params: { ref: id },
			});
			if (ctx.format() === "json") return emit("json", reply, () => "");
			const ref = reply.data.id;
			const [children, features] = await Promise.all([
				ctx.client.call(routes.listRoadmaps, { query: { parent: ref } }),
				ctx.client.call(routes.listFeatures, { query: { roadmap: ref } }),
			]);
			emit("text", reply, (r) =>
				formatRoadmap(r, children.data, features.data),
			);
		});

	listOptions(roadmap.command("list").description("List roadmaps"))
		.option("--parent <id>", "only children of this roadmap, from any project")
		.action(async (opts: PlanListOpts & { parent?: string }) => {
			const reply = await ctx.client.call(routes.listRoadmaps, {
				query: {
					parent: opts.parent,
					status: opts.status,
					...(await listPlace(ctx, opts, opts.parent)),
				},
			});
			emit(ctx.format(), reply, roadmapTable);
		});

	const update = roadmap
		.command("update")
		.description("Update a roadmap's fields")
		.argument("<id>", "roadmap ID")
		.option("--title <title>", "new title")
		.option("--body <text>", "new body")
		.addOption(statusOption())
		.option("--parent <id>", "new parent roadmap")
		.option("--unparent", "make it a top-level roadmap");
	exclusive(update, "parent", "unparent");
	placeOptions(update, MOVE_HELP, GENERAL_HELP).action(
		async (
			id: string,
			opts: PlanUpdateOpts & { parent?: string; unparent?: boolean },
		) => {
			const reply = await ctx.client.call(routes.updateRoadmap, {
				params: { ref: id },
				body: requireChange({
					title: opts.title,
					body: opts.body,
					status: opts.status,
					parent: opts.unparent ? null : opts.parent,
					project: flaggedProject(opts),
				}),
			});
			emit(ctx.format(), reply, (r) => `Updated ${r.id}`);
		},
	);

	rankCommand(roadmap, ctx, "roadmap", routes.rankRoadmap);
}

function formatRoadmap(
	r: Roadmap,
	children: readonly Roadmap[],
	features: readonly Feature[],
): string {
	const sections = [
		fields([
			["ID", r.id],
			["Title", r.title],
			["Project", r.project ?? "general"],
			["Status", r.status],
			["Parent", r.parent],
			["Features", counts(r.feature_counts)],
			["Tickets", counts(r.ticket_counts)],
			["Idea", r.idea],
			["Created", r.created_at],
			["Updated", r.updated_at],
		]),
	];
	if (r.body) sections.push(r.body);
	if (children.length) {
		sections.push(`Roadmaps:\n${indent(roadmapTable(children))}`);
	}
	if (features.length) {
		sections.push(`Features:\n${indent(featureTable(features))}`);
	}
	return sections.join("\n\n");
}
