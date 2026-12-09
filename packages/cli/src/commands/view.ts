import { routes, type viewSchema } from "@uruk/contract";
import type { Command } from "commander";
import type { z } from "zod";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { nonEmpty, rankCommand, requireChange } from "../options.js";
import { emit, fields, table } from "../output.js";
import { hasProjectTerm, parseOrThrow } from "../query-text.js";

type View = z.infer<typeof viewSchema>;

interface ViewOpts {
	name?: string;
	query?: string;
	columns?: string;
	project?: string;
}

const COLUMNS_HELP =
	"comma-separated table columns for the web UI: id, title, status, type, priority, project, repo, feature, parent, children, blocked, updated, created, branch";
const PROJECT_HELP =
	"prefix the query with project:<keys> (views store only a query)";

/** `uruk view …`: saved ticket queries (the web UI's tabs; `ticket list --view`). */
export function registerView(program: Command, ctx: Ctx): void {
	const view = program
		.command("view")
		.description("Manage saved ticket views (named queries)");

	view
		.command("list")
		.description("List views in tab order")
		.action(async () => {
			const reply = await ctx.client.call(routes.listViews);
			emit(ctx.format(), reply, (views) =>
				views.length === 0
					? "No views found."
					: table(
							["ID", "NAME", "QUERY"],
							views.map((v) => [v.id, v.name, v.query]),
						),
			);
		});

	view
		.command("show")
		.description("Show a view")
		.argument("<ref>", "view name or V-n")
		.action(async (ref: string) => {
			const reply = await ctx.client.call(routes.getView, {
				params: { ref },
			});
			emit(ctx.format(), reply, formatView);
		});

	view
		.command("create")
		.description("Create a view; prints its ID")
		.requiredOption("--name <name>", "view name (unique)", nonEmpty)
		.option("--query <query>", "query-language text (default: open tickets)")
		.option("--columns <list>", COLUMNS_HELP)
		.option("-p, --project <keys>", PROJECT_HELP, nonEmpty)
		.action(async (opts: ViewOpts & { name: string }) => {
			const reply = await ctx.client.call(routes.createView, {
				body: {
					name: opts.name,
					query: withProject(opts.query ?? "", opts.project),
					columns: columns(opts.columns),
				},
			});
			emit(ctx.format(), reply, (v) => `Created ${v.id}`);
		});

	view
		.command("update")
		.alias("edit")
		.description("Change a view's name, query or columns")
		.argument("<ref>", "view name or V-n")
		.option("--name <name>", "new name", nonEmpty)
		.option("--query <query>", "new query-language text")
		.option("--columns <list>", COLUMNS_HELP)
		.option("-p, --project <keys>", `${PROJECT_HELP}; needs --query`, nonEmpty)
		.action(async (ref: string, opts: ViewOpts) => {
			if (opts.project !== undefined && opts.query === undefined) {
				throw new UsageError(
					"--project needs --query on update: it prefixes the new query",
				);
			}
			const reply = await ctx.client.call(routes.updateView, {
				params: { ref },
				body: requireChange({
					name: opts.name,
					query:
						opts.query === undefined
							? undefined
							: withProject(opts.query, opts.project),
					columns: columns(opts.columns),
				}),
			});
			emit(ctx.format(), reply, (v) => `Updated ${v.id}`);
		});

	view
		.command("delete")
		.description("Delete a view")
		.argument("<ref>", "view name or V-n")
		.action(async (ref: string) => {
			const reply = await ctx.client.call(routes.deleteView, {
				params: { ref },
			});
			emit(ctx.format(), reply, (v) => `Deleted ${v.id} (${v.name})`);
		});

	rankCommand(view, ctx, "view", routes.rankView);
}

/**
 * The query checked locally (errors point into the user's own text), then
 * `project:<keys> <query>` with `-p`; the query language ANDs the terms.
 * `-p` next to a query that already selects projects is refused.
 */
function withProject(query: string, project: string | undefined): string {
	const parsed = parseOrThrow(query);
	if (project === undefined) return query;
	if (/\s/.test(project)) {
		throw new UsageError("--project takes comma-separated keys, no spaces");
	}
	if (hasProjectTerm(parsed)) {
		throw new UsageError(
			"--project cannot be combined with a query that already has a project: term; put the projects in the query",
		);
	}
	return query.trim() === ""
		? `project:${project}`
		: `project:${project} ${query}`;
}

/** The server validates the names (`invalid_argument` on an unknown column). */
function columns(list: string | undefined): View["columns"] | undefined {
	if (list === undefined) return undefined;
	return list
		.split(",")
		.map((c) => c.trim())
		.filter((c) => c !== "") as View["columns"];
}

function formatView(v: View): string {
	return fields([
		["ID", v.id],
		["Name", v.name],
		["Query", v.query === "" ? "(empty: open tickets)" : v.query],
		["Columns", v.columns.length === 0 ? "(default)" : v.columns.join(", ")],
		["Created", v.created_at],
		["Updated", v.updated_at],
	]);
}
