import { type AgentMessage, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { emit, oneLine } from "../output.js";
import { optionalSession, requireSession } from "../session.js";
import { wakeRequest, wakeTargets } from "../wake.js";
import { minutesAgo } from "./ticket/format.js";

/** `uruk agent send` and `uruk agent inbox`: mail between agent sessions. */
export function registerMail(agent: Command, ctx: Ctx): void {
	agent
		.command("send <to> <text>")
		.description(
			'Mail a session (<harness>@<host>#<id>) or a ticket\'s holder (delivered when it is next claimed if unheld); sent from the calling session, else as a human. Text starting with - goes after --: uruk agent send <to> -- "<text>"',
		)
		.action(async (to: string, text: string) => {
			const session = await optionalSession(ctx);
			const reply = await ctx.client.call(routes.sendMessage, {
				body: {
					from_session_id: session?.id,
					to,
					body: text,
					wake: wakeRequest(ctx),
				},
			});
			emit(
				ctx.format(),
				reply,
				(m) => `Sent to ${m.to_session ?? m.to_ticket ?? to}`,
			);
			await wakeTargets(reply.data.wake);
		});

	agent
		.command("inbox")
		.description(
			"The calling session's unread mail, oldest first (reading here does not mark it read)",
		)
		.option("--all", "include mail already read")
		.action(async (opts: { all?: boolean }) => {
			const id = await requireSession(ctx);
			const reply = await ctx.client.call(routes.sessionInbox, {
				params: { id: String(id) },
				query: { all: opts.all ? "true" : undefined },
			});
			emit(ctx.format(), reply, (messages) =>
				formatInbox(messages, new Date()),
			);
		});
}

/** One line per message (line breaks and controls folded): `from <name|human> [re <ticket>] <age>: <body>`. */
export function formatInbox(
	messages: readonly AgentMessage[],
	now: Date,
): string {
	if (messages.length === 0) return "No mail.";
	return messages
		.map(
			(m) =>
				`from ${oneLine(m.from ?? "human")}${m.to_ticket ? ` re ${oneLine(m.to_ticket)}` : ""} ${minutesAgo(m.created_at, now)}: ${oneLine(m.body)}`,
		)
		.join("\n");
}
