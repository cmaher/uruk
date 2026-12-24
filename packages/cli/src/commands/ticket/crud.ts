import { routes, type Ticket, type UpdateTicketRequest } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { closeNudge } from "../../dream-nudge.js";
import { UsageError } from "../../errors.js";
import {
	clearable,
	exclusive,
	integer,
	nonEmpty,
	rankCommand,
	requireChange,
} from "../../options.js";
import { emit } from "../../output.js";
import { noProject, projectKey, resolveCwd } from "../../resolve.js";
import { optionalSession, requireSession } from "../../session.js";
import { formatTicketDetail, formatTicketList } from "./format.js";
import { listByQuery, type QueryOpts, queryMode } from "./query.js";

const TYPE_HELP = "task, design or reminder (aliases: code, epic, t, c, d, r)";

export function registerTicketCrud(ticket: Command, ctx: Ctx): void {
	ticket
		.command("create")
		.description("Create a ticket; prints its ID")
		.argument("<title>", "ticket title")
		.option(
			"-p, --project <key>",
			"project key (default: the cwd's project, else the parent's)",
			nonEmpty,
		)
		.option("--type <type>", TYPE_HELP)
		.option("--priority <n>", "0 = critical … 4 = backlog (default 2)", integer)
		.option("--body <text>", "ticket body")
		.option("--parent <id>", "parent ticket ID")
		.option("--repo <name>", "repo in the project (default: the cwd's repo)")
		.option("--feature <id>", "feature ID (<project>-Fn or F-n)")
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
			// "no worker" shows only when the holding session has live workers.
			const claim = reply.data.claim;
			const sessionWorkers =
				ctx.format() === "text" && claim !== null && claim.worker === null
					? await hasWorkers(ctx, claim.session)
					: false;
			emit(ctx.format(), reply, (t) =>
				formatTicketDetail(t, new Date(), sessionWorkers),
			);
		});

	ticket
		.command("list")
		.description(
			"List tickets (default: the cwd's project, top-level, status open)",
		)
		.option("-p, --project <keys>", "comma-separated project keys", nonEmpty)
		.option("--all", "tickets from every project")
		.option("-t, --tree <id>", "a ticket and all its descendants, as a tree")
		.option("--parent <id>", "direct children of this ticket")
		.option("--feature <id>", "tickets in this feature (<project>-Fn or F-n)")
		.option("--type <type>", TYPE_HELP)
		.option(
			"--status <list>",
			"comma-separated: open, in_progress, in_review, to_verify, closed (default open; every status with --tree)",
			nonEmpty,
		)
		.option("--children", "include child tickets, not only top-level ones")
		.option(
			"-q, --query <query>",
			"query-language filter, e.g. 'project:ur is:ready prio:<=1'; searches every project unless it has a project: term; archived projects only with a project:, parent:, under: or feature: term (not -project:x or none) (replaces the filter flags above)",
		)
		.option(
			"--view <ref>",
			"saved view (name or V-n): its query, every project unless it has a project: term (archived projects as for -q); ANDed with -q, and a sort: in -q overrides the view's",
			nonEmpty,
		)
		.option(
			"--limit <n>",
			"page size with -q/--view (1-500, default 200)",
			integer,
		)
		.option("--offset <n>", "skip this many matches with -q/--view", integer)
		.action(async (opts: ListOpts & QueryOpts) => {
			if (queryMode(opts)) {
				await listByQuery(ctx, opts);
				return;
			}
			const reply = await ctx.client.call(routes.listTickets, {
				query: {
					project: await listProjects(ctx, opts),
					tree: opts.tree,
					parent: opts.parent,
					feature: opts.feature,
					type: opts.type,
					...listScope(opts),
				},
			});
			emit(ctx.format(), reply, formatTicketList);
		});

	const updateCmd = ticket
		.command("update")
		.alias("edit")
		.description("Update a ticket's fields")
		.argument("<id>", "ticket ID")
		.option("--title <title>", "new title")
		.option("--body <text>", "new body")
		.option(
			"--status <status>",
			"open, in_progress, in_review, to_verify or closed",
			nonEmpty,
		)
		.option("--priority <n>", "new priority (0-4)", integer)
		.option("--type <type>", TYPE_HELP)
		.option("--parent <id>", "new parent ticket ID")
		.option("--unparent", "clear the parent")
		.option("--repo <name>", "repo in the ticket's project")
		.option("--no-repo", "clear the repo")
		.option("--feature <id>", "feature ID (<project>-Fn or F-n)")
		.option("--no-feature", "clear the feature")
		.option("--branch <name>", "branch name")
		.option("--no-branch", "clear the branch")
		.option(
			"--force",
			"allow closing a ticket with open children; with --status in_progress inside an agent session, take the claim from a live holder",
		)
		.option(
			WORKER_FLAG,
			`${WORKER_HELP} (needs --status in_progress)`,
			nonEmpty,
		)
		.option(
			"--no-worker",
			"clear the ticket's worker (needs --status in_progress)",
		);
	exclusive(updateCmd, "worker", "no-worker");
	exclusive(updateCmd, "parent", "unparent");
	for (const field of ["repo", "feature", "branch"]) {
		exclusive(updateCmd, field, `no-${field}`);
	}
	updateCmd.action(async (id: string, opts: UpdateOpts) => {
		if (opts.worker !== undefined && opts.status === undefined) {
			throw new UsageError(WORKER_STATUS_MSG);
		}
		await update(
			ctx,
			id,
			requireChange(
				{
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
					...workerBody(opts.worker),
				},
				["force", "worker", "no_worker"],
			),
		);
	});

	ticket
		.command("close")
		.description("Close a ticket (sugar for update --status closed)")
		.argument("<id>", "ticket ID")
		.option("--force", "close even with open children")
		.action(async (id: string, opts: { force?: boolean }) => {
			const closed = await update(ctx, id, {
				status: "closed",
				force: opts.force,
			});
			// The ticket is closed whatever happens here; a failed check is reported, not fatal.
			try {
				const nudge = await closeNudge(ctx, closed.id, closed.project);
				if (nudge !== null) process.stderr.write(`${nudge}\n`);
			} catch (e) {
				process.stderr.write(
					`warning: brain nudge skipped: ${(e as Error).message}\n`,
				);
			}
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

	const claimCmd = ticket
		.command("claim")
		.description(
			"Claim a ticket for the calling agent session without changing its status",
		)
		.argument("<id>", "ticket ID")
		.option("--force", "take the ticket from a live holder")
		.option(WORKER_FLAG, WORKER_HELP, nonEmpty)
		.option("--no-worker", "clear the ticket's worker");
	exclusive(claimCmd, "worker", "no-worker");
	claimCmd.action(
		async (id: string, opts: { force?: boolean; worker?: string | false }) => {
			const reply = await ctx.client.call(routes.claimTicket, {
				params: { ref: id },
				body: {
					session_id: await requireSession(ctx),
					force: opts.force,
					...workerBody(opts.worker),
				},
			});
			emit(ctx.format(), reply, (t) => `Claimed ${t.id}`);
		},
	);

	ticket
		.command("release")
		.description("Release the calling agent session's claim on a ticket")
		.argument("<id>", "ticket ID")
		.action(async (id: string) => {
			const reply = await ctx.client.call(routes.releaseTicket, {
				params: { ref: id },
				body: { session_id: await requireSession(ctx) },
			});
			emit(ctx.format(), reply, ({ released, ticket }) =>
				released ? `Released ${ticket.id}` : `${ticket.id} was not held`,
			);
		});

	rankCommand(ticket, ctx, "ticket", routes.rankTicket);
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
	worker?: string | false;
}

const WORKER_STATUS_MSG = "--worker and --no-worker need --status in_progress";
const WORKER_FLAG = "--worker <name|agent-id>";
const WORKER_HELP =
	"assign the ticket to this worker of the calling session (made if unknown)";

/** The request fields for `--worker <w>` / `--no-worker`. */
function workerBody(worker: string | false | undefined): {
	worker?: string;
	no_worker?: true;
} {
	if (worker === undefined) return {};
	return worker === false ? { no_worker: true } : { worker };
}

/** Whether the session has live workers (for the "no worker" note of `show`). */
async function hasWorkers(ctx: Ctx, sessionId: number): Promise<boolean> {
	const { data } = await ctx.client.call(routes.listSessions, {
		query: { all: "true" },
	});
	return data.some((s) => s.id === sessionId && s.workers.length > 0);
}

/** `-p` (no repo default), else the cwd's project and repo, else the parent's project. */
async function createTarget(
	ctx: Ctx,
	opts: CreateOpts,
): Promise<{ project: string; repo: string | undefined }> {
	if (opts.project) return { project: opts.project, repo: opts.repo };
	const resolved = await resolveCwd(ctx);
	if (resolved) {
		return {
			project: resolved.project.key,
			repo: opts.repo ?? resolved.repo?.name,
		};
	}
	if (opts.parent === undefined) throw noProject(ctx);
	const { data: parent } = await ctx.client.call(routes.getTicket, {
		params: { ref: opts.parent },
	});
	return { project: parent.project, repo: opts.repo };
}

/**
 * `all` (children and every status) for --tree, --feature and --children;
 * --feature and --children keep the default status open, --tree shows every
 * status, and --status always wins.
 */
function listScope(opts: ListOpts): { all?: "true"; status?: string } {
	if (!(opts.tree || opts.feature || opts.children)) {
		return { status: opts.status };
	}
	return {
		all: "true",
		status: opts.status ?? (opts.tree ? undefined : "open"),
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

/** A status change carries the calling agent session (in_progress claims; closed and open release). */
async function update(
	ctx: Ctx,
	id: string,
	body: UpdateTicketRequest,
): Promise<Ticket> {
	const wantsWorker = body.worker !== undefined || body.no_worker === true;
	if (wantsWorker && body.status !== "in_progress") {
		throw new UsageError(WORKER_STATUS_MSG);
	}
	const session = wantsWorker
		? { id: await requireSession(ctx) }
		: body.status === undefined
			? null
			: await optionalSession(ctx);
	const reply = await ctx.client.call(routes.updateTicket, {
		params: { ref: id },
		body: session ? { ...body, session_id: session.id } : body,
	});
	emit(ctx.format(), reply, (t) => `Updated ${t.id}`);
	return reply.data;
}
