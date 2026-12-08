import {
	type Feature,
	PLAN_STATUSES,
	type Roadmap,
	routes,
} from "@uruk/contract";
import { type Command, Option } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { emit, fields } from "../output.js";
import {
	counts,
	featureTable,
	indent,
	type PlanCreateOpts,
	type PlanUpdateOpts,
	rankCommand,
	roadmapTable,
	STATUS_HELP,
} from "./planning.js";

export function registerRoadmap(program: Command, ctx: Ctx): void {
	const roadmap = program
		.command("roadmap")
		.description("Manage roadmaps (groups of features; can nest)");
	const status = () =>
		new Option("--status <status>", STATUS_HELP).choices(PLAN_STATUSES);

	roadmap
		.command("create")
		.description("Create a roadmap; prints its ID")
		.argument("<title>", "roadmap title")
		.option("--body <text>", "roadmap body")
		.addOption(status())
		.option("--parent <id>", "parent roadmap ID (R-n)")
		.action(
			async (title: string, opts: PlanCreateOpts & { parent?: string }) => {
				const reply = await ctx.client.call(routes.createRoadmap, {
					body: { title, ...opts },
				});
				emit(ctx.format(), reply, (r) => `Created ${r.id}`);
			},
		);

	roadmap
		.command("show")
		.description("Show a roadmap with its child roadmaps and features")
		.argument("<id>", "roadmap ID (R-n)")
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

	roadmap
		.command("list")
		.description("List roadmaps")
		.option("--parent <id>", "only children of this roadmap")
		.option("--status <list>", `comma-separated: ${STATUS_HELP}`)
		.action(async (opts: { parent?: string; status?: string }) => {
			const reply = await ctx.client.call(routes.listRoadmaps, {
				query: opts,
			});
			emit(ctx.format(), reply, roadmapTable);
		});

	roadmap
		.command("update")
		.description("Update a roadmap's fields")
		.argument("<id>", "roadmap ID")
		.option("--title <title>", "new title")
		.option("--body <text>", "new body")
		.addOption(status())
		.option("--parent <id>", "new parent roadmap")
		.option("--unparent", "make it a top-level roadmap")
		.action(
			async (
				id: string,
				opts: PlanUpdateOpts & { parent?: string; unparent?: boolean },
			) => {
				const { unparent, ...rest } = opts;
				if (rest.parent !== undefined && unparent) {
					throw new UsageError(
						"--parent and --unparent are mutually exclusive",
					);
				}
				const reply = await ctx.client.call(routes.updateRoadmap, {
					params: { ref: id },
					body: { ...rest, parent: unparent ? null : rest.parent },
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
			["Status", r.status],
			["Parent", r.parent],
			["Features", counts(r.feature_counts)],
			["Tickets", counts(r.ticket_counts)],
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
