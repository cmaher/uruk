import { type QueueItem, type QueueNext, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { nonEmpty } from "../options.js";
import { emit, oneLine, table } from "../output.js";
import { optionalSession, requireSession } from "../session.js";
import { formatTicketList } from "./ticket/format.js";

const DEFAULT_QUEUE = "main";

interface PlaceOpts {
	first?: boolean;
	before?: string;
	after?: string;
	queue?: string;
}

/**
 * The queue to use: `--queue` (a queue name or a session name), else the
 * calling session's bound queue, else `main`.
 */
async function queueOf(ctx: Ctx, opts: PlaceOpts): Promise<string> {
	if (opts.queue !== undefined) return opts.queue;
	return (await optionalSession(ctx))?.queue ?? DEFAULT_QUEUE;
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
		"queue name or session name (default: main)",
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
			const name = opts.queue ?? session?.queue ?? DEFAULT_QUEUE;
			const body = { tickets: ids, ...place, session: session?.id };
			const reply = await ctx.client.call(routes.addQueueItems, {
				params: { name },
				body,
			});
			emit(
				ctx.format(),
				reply,
				() => `Added ${ids.join(", ")} to queue ${name}.`,
			);
		});

	withQueue(queue.command("remove"))
		.alias("rm")
		.description("Remove tickets from a queue")
		.argument("<ids...>", "ticket IDs")
		.action(async (ids: string[], opts: PlaceOpts) => {
			const name = await queueOf(ctx, opts);
			let reply:
				| Awaited<
						ReturnType<typeof ctx.client.call<typeof routes.removeQueueItem>>
				  >
				| undefined;
			for (const ref of ids) {
				reply = await ctx.client.call(routes.removeQueueItem, {
					params: { name, ref },
				});
			}
			if (reply === undefined) throw new UsageError("no ticket IDs given");
			emit(
				ctx.format(),
				reply,
				() => `Removed ${ids.join(", ")} from queue ${name}.`,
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
			const name = await queueOf(ctx, opts);
			const reply = await ctx.client.call(routes.rankQueueItem, {
				params: { name, ref: id },
				body,
			});
			emit(ctx.format(), reply, () => `Moved ${id} in queue ${name}.`);
		});

	withQueue(queue.command("list"))
		.alias("ls")
		.description("List a queue's items with their leaf counts")
		.option("--all", "include closed tickets")
		.action(async (opts: PlaceOpts & { all?: boolean }) => {
			const name = await queueOf(ctx, opts);
			const reply = await ctx.client.call(routes.listQueueItems, {
				params: { name },
				query: { all: opts.all ? "true" : undefined },
			});
			emit(ctx.format(), reply, (items) => formatItems(name, items));
		});

	withQueue(queue.command("next"))
		.description(
			"What to work on now: the first item with ready work (nothing is claimed)",
		)
		.action(async (opts: PlaceOpts) => {
			const reply = await ctx.client.call(routes.queueNext, {
				params: { name: await queueOf(ctx, opts) },
			});
			emit(ctx.format(), reply, formatNext);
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

function formatNext(next: QueueNext): string {
	const lines: string[] = [];
	if (next.item === null) {
		lines.push(`Nothing ready in queue ${next.queue}.`);
	} else {
		lines.push(
			`Next in ${next.queue}: ${next.item.id} ${oneLine(next.item.title)}`,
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
