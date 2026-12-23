import { type Idea, type IdeaStatus, routes } from "@uruk/contract";
import { type Command, Option } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { requireChange } from "../options.js";
import { emit, fields, table } from "../output.js";
import {
	createProject,
	flaggedProject,
	GENERAL_HELP,
	listPlace,
	listPlaceOptions,
	type PlaceOpts,
	placeOptions,
} from "./planning.js";

interface TextOpts extends PlaceOpts {
	title?: string;
	body?: string;
}

interface ListOpts extends PlaceOpts {
	all?: boolean;
	dropped?: boolean;
	promoted?: boolean;
	everyStatus?: boolean;
}

/** `uruk idea …`: things that might be worth doing, before they are planned. */
export function registerIdea(program: Command, ctx: Ctx): void {
	const idea = program
		.command("idea")
		.description("Manage ideas (not planned yet; promote one to plan it)");

	placeOptions(
		idea
			.command("add")
			.description("Add an idea; prints its ID")
			.argument("<title>", "idea title"),
		"project key (default: the cwd's project, else general)",
		"an idea for no project in particular",
	)
		.option("--body <text>", "notes")
		.action(async (title: string, opts: TextOpts) => {
			const reply = await ctx.client.call(routes.createIdea, {
				body: {
					title,
					body: opts.body,
					project: await createProject(ctx, opts, undefined),
				},
			});
			emit(ctx.format(), reply, (i) => `Created ${i.id}`);
		});

	listPlaceOptions(
		idea.command("list").description("List open ideas, newest first"),
	)
		.option("--dropped", "dropped ideas instead of open ones")
		.option("--promoted", "promoted ideas instead of open ones")
		.option("--every-status", "open, promoted and dropped ideas")
		.action(async (opts: ListOpts) => {
			const reply = await ctx.client.call(routes.listIdeas, {
				query: {
					status: listStatus(opts),
					...(await listPlace(ctx, opts, undefined)),
				},
			});
			emit(ctx.format(), reply, ideaTable);
		});

	idea
		.command("show")
		.description("Show an idea")
		.argument("<id>", "idea ID (<project>-In or I-n)")
		.action(async (id: string) => {
			const reply = await ctx.client.call(routes.getIdea, {
				params: { ref: id },
			});
			emit(ctx.format(), reply, formatIdea);
		});

	placeOptions(
		idea
			.command("update")
			.description("Edit an idea or move it to another project")
			.argument("<id>", "idea ID"),
		"move to this project under a new ID (the old one stays an alias)",
		GENERAL_HELP,
	)
		.option("--title <title>", "new title")
		.option("--body <text>", "new notes")
		.action(async (id: string, opts: TextOpts) => {
			const reply = await ctx.client.call(routes.updateIdea, {
				params: { ref: id },
				body: requireChange({
					title: opts.title,
					body: opts.body,
					project: flaggedProject(opts),
				}),
			});
			emit(ctx.format(), reply, (i) => `Updated ${i.id}`);
		});

	for (const [name, route, description, done] of [
		["drop", routes.dropIdea, "Drop an open idea", "Dropped"],
		["restore", routes.restoreIdea, "Reopen a dropped idea", "Restored"],
	] as const) {
		idea
			.command(name)
			.description(description)
			.argument("<id>", "idea ID")
			.action(async (id: string) => {
				const reply = await ctx.client.call(route, { params: { ref: id } });
				emit(ctx.format(), reply, (i) => `${done} ${i.id}`);
			});
	}

	idea
		.command("promote")
		.description(
			"Create a feature or roadmap from an open idea, in the idea's project",
		)
		.argument("<id>", "idea ID")
		.addOption(
			new Option("--to <kind>", "what it becomes")
				.choices(["feature", "roadmap"])
				.makeOptionMandatory(),
		)
		.option("--roadmap <id>", "roadmap for the new feature (--to feature only)")
		.action(
			async (
				id: string,
				opts: { to: "feature" | "roadmap"; roadmap?: string },
			) => {
				if (opts.to === "roadmap" && opts.roadmap !== undefined) {
					throw new UsageError("--roadmap only goes with --to feature");
				}
				const reply = await ctx.client.call(routes.promoteIdea, {
					params: { ref: id },
					body:
						opts.to === "feature"
							? { to: opts.to, roadmap: opts.roadmap }
							: { to: opts.to },
				});
				emit(
					ctx.format(),
					reply,
					(i) => `Promoted ${i.id} -> ${i.promoted_to}`,
				);
			},
		);
}

/** Undefined (the server's default, open) without a status flag. */
function listStatus(opts: ListOpts): string | undefined {
	const wanted: IdeaStatus[] = opts.everyStatus
		? ["open", "promoted", "dropped"]
		: [
				...(opts.promoted ? (["promoted"] as const) : []),
				...(opts.dropped ? (["dropped"] as const) : []),
			];
	return wanted.length ? wanted.join(",") : undefined;
}

function ideaTable(ideas: readonly Idea[]): string {
	if (ideas.length === 0) return "No ideas found.";
	return table(
		["ID", "STATUS", "CREATED", "TITLE"],
		ideas.map((i) => [
			i.id,
			i.promoted_to === null ? i.status : `${i.status} -> ${i.promoted_to}`,
			i.created_at.slice(0, 10),
			i.title,
		]),
	);
}

function formatIdea(i: Idea): string {
	const head = fields([
		["ID", i.id],
		["Title", i.title],
		["Project", i.project ?? "general"],
		["Status", i.status],
		["Promoted to", i.promoted_to],
		["Created", i.created_at],
		["Updated", i.updated_at],
	]);
	return i.body ? `${head}\n\n${i.body}` : head;
}
