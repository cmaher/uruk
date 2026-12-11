import { type AgentSession, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { emit, table } from "../output.js";
import { minutesAgo } from "./ticket/format.js";

export function registerAgent(program: Command, ctx: Ctx): void {
	const agent = program
		.command("agent")
		.description("Agent sessions (Claude Code, Codex, agy) and their claims");

	agent
		.command("ls")
		.alias("list")
		.description("List live agent sessions and the tickets they hold")
		.option("--all", "include stale sessions")
		.action(async (opts: { all?: boolean }) => {
			const reply = await ctx.client.call(routes.listSessions, {
				query: { all: opts.all ? "true" : undefined },
			});
			emit(ctx.format(), reply, (sessions) =>
				formatSessions(sessions, new Date()),
			);
		});
}

export function formatSessions(
	sessions: readonly AgentSession[],
	now: Date,
): string {
	if (sessions.length === 0) return "No agent sessions.";
	const rows = sessions.map((s) => [
		s.name,
		minutesAgo(s.last_seen_at, now) + (s.stale ? " (stale)" : ""),
		s.repo ? `${s.project}/${s.repo}${s.branch ? `@${s.branch}` : ""}` : s.cwd,
		s.claims.map((c) => c.id).join(", ") || "-",
	]);
	return `${table(["SESSION", "LAST SEEN", "WHERE", "HOLDS"], rows)}\n\n${sessions.length} session(s)`;
}
