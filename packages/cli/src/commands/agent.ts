import { type AgentSession, routes, type Ticket } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { emit, table } from "../output.js";
import { registerMail } from "./agent-mail.js";
import { registerStreams } from "./agent-streams.js";
import {
	claimedTickets,
	registerWorkers,
	workerHolds,
} from "./agent-workers.js";
import { minutesAgo } from "./ticket/format.js";

export function registerAgent(program: Command, ctx: Ctx): void {
	const agent = program
		.command("agent")
		.description(
			"Agent sessions (Claude Code, Codex, agy), their claims and mail",
		);
	registerStreams(agent, ctx);
	registerMail(agent, ctx);
	registerWorkers(agent, ctx);

	agent
		.command("ls")
		.alias("list")
		.description("List live agent sessions and the tickets they hold")
		.option("--all", "include stale sessions")
		.action(async (opts: { all?: boolean }) => {
			const reply = await ctx.client.call(routes.listSessions, {
				query: { all: opts.all ? "true" : undefined },
			});
			// The worker of each held ticket is on the ticket, not the session listing.
			const held =
				ctx.format() === "text" && reply.data.some((s) => s.workers.length > 0)
					? (await claimedTickets(ctx)).tickets
					: [];
			emit(ctx.format(), reply, (sessions) =>
				formatSessions(sessions, new Date(), held),
			);
		});

	agent
		.command("hook <harness> <event>")
		.description(
			"Run as a harness hook (claude|codex|agy; start|beat|end): reads the hook JSON on stdin; never fails (errors go to $URUK_HOME/hook.log)",
		);
}

export function formatSessions(
	sessions: readonly AgentSession[],
	now: Date,
	held: readonly Pick<Ticket, "id" | "claim">[] = [],
): string {
	if (sessions.length === 0) return "No agent sessions.";
	const rows = sessions.map((s) => [
		s.name,
		minutesAgo(s.last_seen_at, now) + (s.stale ? " (stale)" : ""),
		s.repo ? `${s.project}/${s.repo}${s.branch ? `@${s.branch}` : ""}` : s.cwd,
		s.queue ?? "-",
		s.claims.map((c) => c.id).join(", ") || "-",
	]);
	const lines = sessions.flatMap((s) => workerLines(s, now, held));
	const workers = lines.length ? `\n\nWorkers:\n${lines.join("\n")}` : "";
	return `${table(["SESSION", "LAST SEEN", "WHERE", "QUEUE", "HOLDS"], rows)}${workers}\n\n${sessions.length} session(s)`;
}

/** `  <session>/w3 Explore 2m ago: uruk-12, uruk-14` per live worker (`(quiet)` marked). */
function workerLines(
	s: AgentSession,
	now: Date,
	held: readonly Pick<Ticket, "id" | "claim">[],
): string[] {
	return s.workers.map((w) => {
		const holds = workerHolds({ session: s.id, name: w.name }, held);
		return `  ${s.name}/${w.name} ${w.agent_type ?? "-"} ${minutesAgo(w.last_seen_at, now)}${w.quiet ? " (quiet)" : ""}: ${holds.join(", ") || "-"}`;
	});
}
