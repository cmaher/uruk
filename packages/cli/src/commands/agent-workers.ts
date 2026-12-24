import { type ListedWorker, routes, type Ticket } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { nonEmpty } from "../options.js";
import { emit, table } from "../output.js";
import { requireSession } from "../session.js";
import { minutesAgo } from "./ticket/format.js";

/** The most tickets one `claimed:yes` query returns (the server's page cap). */
const HOLD_PAGE = 500;

/** `uruk agent worker start|beat|end|ls`: the calling session's subagent workers. */
export function registerWorkers(agent: Command, ctx: Ctx): void {
	const worker = agent
		.command("worker")
		.description(
			"Subagent workers of the calling session (start, beat, end) and every session's (ls); hand a ticket to one with ticket claim --worker",
		);

	worker
		.command("start <name>")
		.description(
			"Start (or revive) a worker in the calling session; <name> is lowercase letters, digits and -, up to 32",
		)
		.option(
			"--type <agent type>",
			"what kind of agent it is (e.g. Explore)",
			nonEmpty,
		)
		.action(async (name: string, opts: { type?: string }) => {
			const id = await requireSession(ctx);
			const reply = await ctx.client.call(routes.startWorker, {
				params: { id: String(id) },
				body: { name, agent_type: opts.type },
			});
			emit(ctx.format(), reply, (w) => `Started worker ${w.name}`);
		});

	for (const [verb, route, past] of [
		["beat", routes.beatWorker, "Beat"],
		["end", routes.endWorker, "Ended"],
	] as const) {
		worker
			.command(`${verb} <name>`)
			.description(
				verb === "beat"
					? "Mark the worker (name or agent id; made if unknown) and the calling session active; takes no mail"
					: "End the worker; its claims stay with the session, without a worker",
			)
			.action(async (name: string) => {
				const id = await requireSession(ctx);
				const reply = await ctx.client.call(route, {
					params: { id: String(id), worker: name },
				});
				emit(ctx.format(), reply, (w) =>
					verb === "beat" && w.ended_at !== null
						? `Worker ${w.name} has ended; beat ignored (run uruk agent worker start ${w.name} to revive it).`
						: `${past} worker ${w.name}`,
				);
			});
	}

	worker
		.command("ls")
		.alias("list")
		.description("List live workers of live sessions and the tickets they hold")
		.option("--quiet", "only workers unseen for 10 minutes")
		.option("--all", "include ended workers")
		.action(async (opts: { quiet?: boolean; all?: boolean }) => {
			const reply = await ctx.client.call(routes.listWorkers, {
				query: {
					quiet: opts.quiet ? "true" : undefined,
					all: opts.all ? "true" : undefined,
				},
			});
			if (ctx.format() === "json") {
				emit("json", reply, () => "");
				return;
			}
			const held = await claimedTickets(ctx);
			emit("text", reply, (workers) =>
				formatWorkers(workers, held.tickets, new Date()),
			);
		});
}

/** The tickets an agent session holds (one page: the server's cap). */
export async function claimedTickets(
	ctx: Ctx,
): Promise<{ tickets: Ticket[]; total: number }> {
	const { data } = await ctx.client.call(routes.queryTickets, {
		query: { q: "claimed:yes", limit: HOLD_PAGE },
	});
	return data;
}

/** The ids of the tickets `worker` holds, from the claimed tickets. */
export function workerHolds(
	worker: Pick<ListedWorker, "session" | "name">,
	held: readonly Pick<Ticket, "id" | "claim">[],
): string[] {
	return held
		.filter(
			(t) =>
				t.claim?.session === worker.session &&
				t.claim.worker?.name === worker.name,
		)
		.map((t) => t.id);
}

export function formatWorkers(
	workers: readonly ListedWorker[],
	held: readonly Pick<Ticket, "id" | "claim">[],
	now: Date,
): string {
	if (workers.length === 0) return "No workers.";
	const rows = workers.map((w) => [
		`${w.session_name}/${w.name}${w.ended_at ? " (ended)" : w.quiet ? " (quiet)" : ""}`,
		w.agent_type ?? "-",
		w.harness_agent_id ?? "-",
		minutesAgo(w.last_seen_at, now),
		workerHolds(w, held).join(", ") || "-",
	]);
	return `${table(["WORKER", "TYPE", "AGENT ID", "ACTIVE", "HOLDS"], rows)}\n\n${workers.length} worker(s)`;
}
