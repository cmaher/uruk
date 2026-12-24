import {
	type AgentSession,
	type QueueItem,
	type QueueNext,
	routes,
} from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { nonEmpty } from "../options.js";
import { emit, oneLine, table } from "../output.js";
import { optionalSession, requireSession } from "../session.js";
import { wakeRequest, wakeTargets } from "../wake.js";
import { formatTicketList } from "./ticket/format.js";

const DEFAULT_QUEUE = "main";
/** `<harness>@<host>#<id>`: a session name as a queue target. */
const SESSION_REF = /^[^@#]+@.+#\d+$/;

interface PlaceOpts {
	first?: boolean;
	before?: string;
	after?: string;
	queue?: string;
}

/** The queue a command works on: what to send, and the session it came from when known. */
interface Target {
	name: string;
	/** The session whose queue it is (the calling session's default), with its queue. */
	via?: { session: string; queue: string };
}

/**
 * The queue to use: `--queue` (a queue name or a session name), else the
 * calling session's bound queue, else `main`.
 */
async function targetOf(
	ctx: Ctx,
	opts: PlaceOpts,
	session?: AgentSession | null,
): Promise<Target> {
	if (opts.queue !== undefined) return { name: opts.queue };
	const me = session === undefined ? await optionalSession(ctx) : session;
	if (me?.queue) {
		return { name: me.queue, via: { session: me.name, queue: me.queue } };
	}
	return { name: DEFAULT_QUEUE };
}

/** `describe` for text output only: JSON output never looks anything up. */
async function labelFor(ctx: Ctx, target: Target): Promise<string> {
	return ctx.format() === "json" ? target.name : describe(ctx, target);
}

/**
 * How text output names the queue: the resolved queue, plus the session it
 * belongs to when the target was a session name or the session default
 * (`side (claude@mini#1's queue)`). JSON output never needs it.
 */
async function describe(ctx: Ctx, target: Target): Promise<string> {
	if (target.via) {
		return `${target.via.queue} (${target.via.session}'s queue)`;
	}
	if (!SESSION_REF.test(target.name)) return target.name;
	const { data } = await ctx.client.call(routes.listSessions, {
		query: { all: "true" },
	});
	const found = data.find((s) => s.name === target.name);
	return found?.queue ? `${found.queue} (${target.name}'s queue)` : target.name;
}

/** The placement flags as a body fragment; `required` makes none a usage error. More than one always is. */
function placement(
	opts: PlaceOpts,
	required: boolean,
): { first?: true; before?: string; after?: string } {
	const given = [
		opts.first ? "--first" : null,
		opts.before !== undefined ? "--before" : null,
		opts.after !== undefined ? "--after" : null,
	].filter((flag) => flag !== null);
	if (given.length > 1) {
		throw new UsageError(
			`${given.join(", ")} are mutually exclusive; pass at most one of --first, --before, --after`,
		);
	}
	if (required && given.length === 0) {
		throw new UsageError("pass exactly one of --first, --before or --after");
	}
	return {
		...(opts.first ? { first: true as const } : {}),
		...(opts.before !== undefined ? { before: opts.before } : {}),
		...(opts.after !== undefined ? { after: opts.after } : {}),
	};
}

function withQueue(cmd: Command): Command {
	return cmd.option(
		"--queue <name>",
		"queue name or session name (default: the calling session's queue, else main)",
		nonEmpty,
	);
}

function withPlacement(cmd: Command, verb: string): Command {
	return cmd
		.option("--first", `${verb} at the front`)
		.option("--before <id>", `${verb} before this queued ticket`, nonEmpty)
		.option("--after <id>", `${verb} after this queued ticket`, nonEmpty);
}

/** `uruk queue …`: named, ordered work queues of tickets. */
export function registerQueue(program: Command, ctx: Ctx): void {
	const queue = program
		.command("queue")
		.description(
			"Work queues: ordered tickets an agent works through (--queue <name>, default main)",
		);

	withPlacement(
		withQueue(queue.command("add")).description(
			"Add tickets to the end of a queue, or at --first/--before/--after",
		),
		"place",
	)
		.argument("<ids...>", "ticket IDs")
		.action(async (ids: string[], opts: PlaceOpts) => {
			const place = placement(opts, false);
			const session = await optionalSession(ctx);
			const target = await targetOf(ctx, opts, session);
			const body = {
				tickets: ids,
				...place,
				session: session?.id,
				wake: wakeRequest(ctx),
			};
			const reply = await ctx.client.call(routes.addQueueItems, {
				params: { name: target.name },
				body,
			});
			const label = await labelFor(ctx, target);
			emit(
				ctx.format(),
				reply,
				() => `Added ${ids.join(", ")} to queue ${label}.`,
			);
			await wakeTargets(reply.data.wake);
		});

	withQueue(queue.command("remove"))
		.alias("rm")
		.description(
			"Remove tickets from a queue, one request per ID in order; it stops at the first failure (earlier IDs stay removed and are listed on stderr as 'removed: ...')",
		)
		.argument("<ids...>", "ticket IDs")
		.action(async (ids: string[], opts: PlaceOpts) => {
			const target = await targetOf(ctx, opts);
			const name = target.name;
			const removed: string[] = [];
			let reply:
				| Awaited<
						ReturnType<typeof ctx.client.call<typeof routes.removeQueueItem>>
				  >
				| undefined;
			for (const ref of ids) {
				try {
					reply = await ctx.client.call(routes.removeQueueItem, {
						params: { name, ref },
					});
				} catch (err) {
					if (removed.length > 0) {
						process.stderr.write(`removed: ${removed.join(", ")}\n`);
					}
					throw err;
				}
				removed.push(ref);
			}
			if (reply === undefined) throw new UsageError("no ticket IDs given");
			const label = await labelFor(ctx, target);
			emit(
				ctx.format(),
				reply,
				() => `Removed ${ids.join(", ")} from queue ${label}.`,
			);
		});

	withPlacement(
		withQueue(queue.command("move")).description(
			"Move a queued ticket (exactly one of --first, --before, --after)",
		),
		"move",
	)
		.argument("<id>", "ticket ID")
		.action(async (id: string, opts: PlaceOpts) => {
			const body = placement(opts, true);
			const target = await targetOf(ctx, opts);
			const reply = await ctx.client.call(routes.rankQueueItem, {
				params: { name: target.name, ref: id },
				body,
			});
			const label = await labelFor(ctx, target);
			emit(ctx.format(), reply, () => `Moved ${id} in queue ${label}.`);
		});

	withQueue(queue.command("list"))
		.alias("ls")
		.description("List a queue's items with their leaf counts")
		.option("--all", "include closed tickets")
		.action(async (opts: PlaceOpts & { all?: boolean }) => {
			const target = await targetOf(ctx, opts);
			const reply = await ctx.client.call(routes.listQueueItems, {
				params: { name: target.name },
				query: { all: opts.all ? "true" : undefined },
			});
			const label = await labelFor(ctx, target);
			emit(ctx.format(), reply, (items) => formatItems(label, items));
		});

	withQueue(queue.command("next"))
		.description(
			"What to work on now: the first item with ready work (nothing is claimed)",
		)
		.action(async (opts: PlaceOpts) => {
			const target = await targetOf(ctx, opts);
			const reply = await ctx.client.call(routes.queueNext, {
				params: { name: target.name },
			});
			const label = await labelFor(ctx, target);
			emit(ctx.format(), reply, (next) => formatNext(next, label));
		});

	queue
		.command("use")
		.description(
			"Bind the calling agent session to a queue (--none unbinds); its queue commands and start hook then use it",
		)
		.argument("[name]", "queue name")
		.option("--none", "unbind the session")
		.action(async (name: string | undefined, opts: { none?: boolean }) => {
			if ((name === undefined) === (opts.none !== true)) {
				throw new UsageError("pass a queue name or --none");
			}
			const id = await requireSession(ctx);
			const reply = await ctx.client.call(routes.bindSessionQueue, {
				params: { id: String(id) },
				body: { queue: name ?? null },
			});
			emit(ctx.format(), reply, (s) =>
				s.queue === null
					? `Session ${s.name} is no longer bound to a queue.`
					: `Session ${s.name} now uses queue ${s.queue}.`,
			);
		});

	queue
		.command("queues")
		.description("List queues and their item counts")
		.action(async () => {
			const reply = await ctx.client.call(routes.listQueues);
			emit(ctx.format(), reply, (queues) =>
				queues.length === 0
					? "No queues."
					: table(
							["NAME", "ITEMS"],
							queues.map((q) => [q.name, String(q.items)]),
						),
			);
		});
}

function formatItems(name: string, items: readonly QueueItem[]): string {
	if (items.length === 0) return `Queue ${name} is empty.`;
	return table(
		["POS", "ID", "STATUS", "READY", "BLOCKED", "WORKING", "VERIFY", "TITLE"],
		items.map((i) => [
			String(i.position),
			i.id,
			i.status,
			String(i.counts.ready),
			String(i.counts.blocked),
			String(i.counts.in_progress + i.counts.in_review + i.counts.stale),
			String(i.counts.to_verify),
			oneLine(i.title),
		]),
	);
}

/** `3 to_verify, 1 blocked` (non-zero parts only), or "all done, close it?". */
function skippedReason(counts: QueueNext["skipped"][number]["counts"]): string {
	const parts = [
		[counts.to_verify, "to_verify"],
		[counts.blocked, "blocked"],
		[counts.in_progress + counts.in_review + counts.stale, "in progress"],
	]
		.filter(([n]) => n !== 0)
		.map(([n, label]) => `${n} ${label}`);
	return parts.length === 0 ? "all done, close it?" : parts.join(", ");
}

function formatNext(next: QueueNext, label: string): string {
	const lines: string[] = [];
	if (next.item === null) {
		lines.push(`Nothing ready in queue ${label}.`);
	} else {
		lines.push(
			`Next in ${label}: ${next.item.id} ${oneLine(next.item.title)}`,
			"",
			formatTicketList(next.ready),
		);
	}
	if (next.skipped.length > 0) {
		lines.push(
			"",
			"Skipped:",
			...next.skipped.map(
				(s) => `  ${s.id} ${oneLine(s.title)} — ${skippedReason(s.counts)}`,
			),
		);
	}
	return lines.join("\n");
}
