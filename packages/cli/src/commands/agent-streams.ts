import {
	routes,
	type Stream,
	type StreamState,
	type StreamsResponse,
} from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { nonEmpty } from "../options.js";
import { emit } from "../output.js";

const GLYPHS: Readonly<Record<StreamState, string>> = {
	done: "✓",
	in_progress: "▶",
	in_review: "◆",
	to_verify: "◇",
	ready: "○",
	blocked: "✗",
	stale: "!",
};

/** `uruk agent streams`: work streams in flight, as a tree or mermaid. */
export function registerStreams(agent: Command, ctx: Ctx): void {
	agent
		.command("streams")
		.description(
			"Work streams in flight: epics with claimed or in_progress/in_review/to_verify work, and idle sessions",
		)
		.option(
			"-p, --project <key>",
			"only this project (default: every unarchived project)",
			nonEmpty,
		)
		.option("--mermaid", "print each stream as a mermaid flowchart")
		.action(async (opts: { project?: string; mermaid?: boolean }) => {
			const reply = await ctx.client.call(routes.listStreams, {
				query: { project: opts.project },
			});
			emit(ctx.format(), reply, (data) =>
				opts.mermaid ? formatMermaid(data) : formatStreams(data),
			);
		});
}

/** Each stream's mermaid, separated by blank lines. */
export function formatMermaid(data: StreamsResponse): string {
	if (data.streams.length === 0) return "%% No work streams in flight.";
	return data.streams.map((s) => s.mermaid).join("\n\n");
}

/** An indented tree per stream (glyph, id, title, state, holder), then idle sessions. */
export function formatStreams(data: StreamsResponse): string {
	const blocks = data.streams.map(formatStream);
	if (blocks.length === 0) blocks.push("No work streams in flight.");
	if (data.idle.length > 0) {
		blocks.push(`Idle: ${data.idle.map((s) => s.name).join(", ")}`);
	}
	return blocks.join("\n\n");
}

function formatStream(stream: Stream): string {
	const depth = new Map<string, number>();
	return stream.nodes
		.map((node) => {
			const d = node.parent === null ? 0 : (depth.get(node.parent) ?? -1) + 1;
			depth.set(node.id, d);
			const holder = node.claim
				? ` · ${node.claim.name}${node.claim.worker ? `/${node.claim.worker.name}` : ""}${node.claim.stale ? " (stale)" : ""}`
				: "";
			return `${"  ".repeat(d)}${GLYPHS[node.state]} ${node.id} ${node.title} [${node.state}]${holder}`;
		})
		.join("\n");
}
