import { type BrainHit, type ReindexResult, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { exclusive, integer } from "../../options.js";
import { emit, table } from "../../output.js";

export function registerBrainSearch(brain: Command, ctx: Ctx): void {
	brain
		.command("reindex")
		.description("Rescan brain markdown into the search index")
		.argument("[name]", "brain name (default: every brain)")
		.action(async (name: string | undefined) => {
			const reply = await ctx.client.call(routes.reindexBrains, {
				body: { brain: name },
			});
			emit(ctx.format(), reply, formatReindex);
			if (ctx.format() === "text") {
				for (const r of reply.data.filter((r) => r.missing)) {
					process.stderr.write(
						`warning: brain ${r.brain}: directory is missing; skipped\n`,
					);
				}
			}
		});

	const search = brain
		.command("search")
		.description("Full-text search brain markdown, best matches first")
		.argument("<query>", "words to find (all must match; word* for a prefix)")
		.option("--brain <name>", "only this brain")
		.option("--project <key>", "only this project's brain section")
		.option("--shared", "only the shared/ section")
		.option("--limit <n>", "maximum results (default 20)", integer);
	exclusive(search, "project", "shared").action(
		async (
			query: string,
			opts: { brain?: string; project?: string; shared?: true; limit?: number },
		) => {
			const reply = await ctx.client.call(routes.searchBrains, {
				query: {
					q: query,
					brain: opts.brain,
					project: opts.project,
					shared: opts.shared ? "true" : undefined,
					limit: opts.limit,
				},
			});
			emit(ctx.format(), reply, formatHits);
		},
	);
}

function formatReindex(results: ReindexResult[]): string {
	const found = results.filter((r) => !r.missing);
	return found.length === 0
		? "No brains indexed."
		: table(
				["BRAIN", "INDEXED", "REMOVED", "SKIPPED"],
				found.map((r) => [
					r.brain,
					String(r.indexed),
					String(r.removed),
					String(r.skipped),
				]),
			);
}

function formatHits(hits: BrainHit[]): string {
	if (hits.length === 0) return "No matches.";
	return hits
		.map(
			(h) =>
				`${h.abs_path}  ${h.title}\n    ${h.snippet.replace(/\s+/g, " ").trim()}`,
		)
		.join("\n");
}
