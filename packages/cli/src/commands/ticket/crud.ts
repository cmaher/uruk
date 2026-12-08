import { routes, type UpdateTicketRequest } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { UsageError } from "../../errors.js";
import { clearable, integer, rankBody } from "../../options.js";
import { emit } from "../../output.js";
import { noProject, projectKey, resolveCwd } from "../../resolve.js";
import { formatTicketDetail, formatTicketList } from "./format.js";

const TYPE_HELP = "task, design or reminder (aliases: code, epic, t, d, r)";

export function registerTicketCrud(ticket: Command, ctx: Ctx): void {
	ticket
		.command("create")
		.description("Create a ticket; prints its ID")
		.argument("<title>", "ticket title")
		.option("-p, --project <key>", "project key (default: the cwd's project)")
		.option("--type <type>", TYPE_HELP)
		.option("--priority <n>", "0 = critical … 4 = backlog (default 2)", integer)
		.option("--body <text>", "ticket body")
		.option("--parent <id>", "parent ticket ID")
		.option("--repo <name>", "repo in the project (default: the cwd's repo)")
		.option("--feature <id>", "feature ID (F-n)")
		.option("--branch <name>", "branch name")
		.action(async (title: string, opts: CreateOpts) => {
			const { project, repo } = await createTarget(ctx, opts);
			const reply = await ctx.client.call(routes.createTicket, {
				body: {
					project,
					title,
					repo,
					type: opts.type,
					priority: opts.priority,
					body: opts.body,
					parent: opts.parent,
					feature: opts.feature,
					branch: opts.branch,
				},
			});
			emit(ctx.format(), reply, (t) => `Created ${t.id}`);
		});

	ticket
		.command("show")
		.description("Show a ticket's full detail")
		.argument("<id>", "ticket ID or old alias")
		.action(async (id: string) => {
			const reply = await ctx.client.call(routes.getTicket, {
				params: { ref: id },
			});
			emit(ctx.format(), reply, formatTicketDetail);
		});

	ticket
		.command("list")
		.description(
			"List tickets (default: the cwd's project, top-level, status open)",
		)
		.option("-p, --project <keys>", "comma-separated project keys")
		.option("--all", "tickets from every project")
		.option("-t, --tree <id>", "a ticket and all its descendants, as a tree")
		.option("--parent <id>", "direct children of this ticket")
		.option("--feature <id>", "tickets in this feature (F-n)")
		.option("--type <type>", TYPE_HELP)
		.option("--status <list>", "comma-separated: open, in_progress, closed")
		.option("--children", "include child tickets, not only top-level ones")
		.action(async (opts: ListOpts) => {
			const reply = await ctx.client.call(routes.listTickets, {
				query: {
					project: await listProjects(ctx, opts),
					tree: opts.tree,
					parent: opts.parent,
					feature: opts.feature,
					type: opts.type,
					status: opts.status ?? (opts.children ? "open" : undefined),
					all: opts.children ? "true" : undefined,
				},
			});
			emit(ctx.format(), reply, formatTicketList);
		});

	ticket
		.command("update")
		.alias("edit")
		.description("Update a ticket's fields")
		.argument("<id>", "ticket ID")
		.option("--title <title>", "new title")
		.option("--body <text>", "new body")
		.option("--status <status>", "open, in_progress or closed")
		.option("--priority <n>", "new priority (0-4)", integer)
		.option("--type <type>", TYPE_HELP)
		.option("--parent <id>", "new parent ticket ID")
		.option("--unparent", "clear the parent")
		.option("--repo <name>", "repo in the ticket's project")
		.option("--no-repo", "clear the repo")
		.option("--feature <id>", "feature ID (F-n)")
		.option("--no-feature", "clear the feature")
		.option("--branch <name>", "branch name")
		.option("--no-branch", "clear the branch")
		.option("--force", "allow closing a ticket with open children")
		.action(async (id: string, opts: UpdateOpts) => {
			if (opts.parent !== undefined && opts.unparent) {
				throw new UsageError("--parent and --unparent are mutually exclusive");
			}
			await update(ctx, id, {
				title: opts.title,
				body: opts.body,
				status: opts.status as UpdateTicketRequest["status"],
				priority: opts.priority,
				type: opts.type,
				parent: opts.unparent ? null : opts.parent,
				repo: clearable(opts.repo),
				feature: clearable(opts.feature),
				branch: clearable(opts.branch),
				force: opts.force,
			});
		});

	ticket
		.command("close")
		.description("Close a ticket (sugar for update --status closed)")
		.argument("<id>", "ticket ID")
		.option("--force", "close even with open children")
		.action(async (id: string, opts: { force?: boolean }) => {
			await update(ctx, id, { status: "closed", force: opts.force });
		});

	ticket
		.command("open")
		.description("Reopen a ticket (sugar for update --status open)")
		.argument("<id>", "ticket ID")
		.action(async (id: string) => {
			await update(ctx, id, { status: "open" });
		});

	ticket
		.command("move")
		.description(
			"Move a ticket (and its same-project descendants) to another project",
		)
		.argument("<id>", "ticket ID")
		.argument("<project>", "target project key")
		.option("--no-children", "move only this ticket")
		.action(
			async (id: string, project: string, opts: { children: boolean }) => {
				const reply = await ctx.client.call(routes.moveTicket, {
					params: { ref: id },
					body: { project, children: opts.children },
				});
				emit(ctx.format(), reply, ({ moved }) =>
					moved.map((m) => `Moved ${m.from} -> ${m.to}`).join("\n"),
				);
			},
		);

	ticket
		.command("rank")
		.description("Place a ticket directly before or after a sibling")
		.argument("<id>", "ticket ID")
		.option("--before <id>", "sibling to place it before")
		.option("--after <id>", "sibling to place it after")
		.action(async (id: string, opts: { before?: string; after?: string }) => {
			const reply = await ctx.client.call(routes.rankTicket, {
				params: { ref: id },
				body: rankBody(opts),
			});
			emit(ctx.format(), reply, (t) => `Ranked ${t.id}`);
		});
}

interface CreateOpts {
	project?: string;
	type?: string;
	priority?: number;
	body?: string;
	parent?: string;
	repo?: string;
	feature?: string;
	branch?: string;
}

interface ListOpts {
	project?: string;
	all?: boolean;
	tree?: string;
	parent?: string;
	feature?: string;
	type?: string;
	status?: string;
	children?: boolean;
}

interface UpdateOpts {
	title?: string;
	body?: string;
	status?: string;
	priority?: number;
	type?: string;
	parent?: string;
	unparent?: boolean;
	repo?: string | false;
	feature?: string | false;
	branch?: string | false;
	force?: boolean;
}

/** `-p` (no repo default), else the cwd's project and repo. */
async function createTarget(
	ctx: Ctx,
	opts: CreateOpts,
): Promise<{ project: string; repo: string | undefined }> {
	if (opts.project) return { project: opts.project, repo: opts.repo };
	const resolved = await resolveCwd(ctx);
	if (!resolved) throw noProject(ctx);
	return {
		project: resolved.project.key,
		repo: opts.repo ?? resolved.repo?.name,
	};
}

/** No project filter for --all or ticket-scoped listings; else -p or the cwd's project. */
async function listProjects(
	ctx: Ctx,
	opts: ListOpts,
): Promise<string | undefined> {
	if (opts.project) return opts.project;
	if (opts.all || opts.tree || opts.parent || opts.feature) return undefined;
	return projectKey(ctx, undefined, " or --all");
}

async function update(
	ctx: Ctx,
	id: string,
	body: UpdateTicketRequest,
): Promise<void> {
	const reply = await ctx.client.call(routes.updateTicket, {
		params: { ref: id },
		body,
	});
	emit(ctx.format(), reply, (t) => `Updated ${t.id}`);
}
