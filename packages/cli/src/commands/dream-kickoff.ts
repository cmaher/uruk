/**
 * `uruk dream links|due|start|finish`: what connects a brain's sections, whether it needs
 * dreaming, and launching `/brain:dream` in the brain's Rex session. Dream itself runs in the
 * agent Rex starts, never in the server.
 */
import { existsSync } from "node:fs";
import {
	DREAM_OUTCOMES,
	type DreamOutcome,
	type LinkCandidate,
	routes,
} from "@uruk/contract";
import { dreamDue, dreamRefLinks } from "@uruk/dream";
import { type Command, Option } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { hasSession, newBlock, rexBinary, rexJson } from "../rex.js";
import {
	type BrainOpts,
	brainOf,
	failing,
	print,
	ticketLookup,
} from "./dream.js";

/** What `rex run` starts: the brain:dream skill in Claude Code, told which brain. */
export function dreamCommand(brain: string): string[] {
	return ["claude", `/brain:dream ${brain}`];
}

export function registerDreamKickoff(
	sub: (name: string, description: string) => Command,
	ctx: Ctx,
): void {
	sub(
		"links",
		"Cross-section connections: markdown links, shared refs, ticket edges, duplicate titles",
	).action(
		failing(async (opts: BrainOpts) => {
			const brain = await brainOf(ctx, opts);
			const { data } = await ctx.client.call(routes.brainLinks, {
				params: { name: brain.name },
			});
			const markdown = data.filter((c) => c.kind === "markdown");
			const rest = data.filter((c) => c.kind !== "markdown");
			const refs: LinkCandidate[] = dreamRefLinks(brain.path);
			print(ctx, [...markdown, ...refs, ...rest]);
		}),
	);

	sub(
		"due",
		"Whether the brain needs dreaming: closed tickets in streams, days since, transcripts, new links",
	).action(
		failing(async (opts: BrainOpts) => {
			const brain = await brainOf(ctx, opts);
			// New links are counted from the index: bring it up to date first.
			await ctx.client.call(routes.reindexBrains, {
				body: { brain: brain.name },
			});
			const { data } = await ctx.client.call(routes.listDreamRuns, {
				params: { name: brain.name },
			});
			print(
				ctx,
				await dreamDue(brain.path, {
					ticketLookup: ticketLookup(ctx),
					newLinks: data.new_links,
				}),
			);
		}),
	);

	sub(
		"start",
		"Launch /brain:dream in a new tab of the brain's Rex session and record the run",
	).action(
		failing(async (opts: BrainOpts) => {
			const brain = await brainOf(ctx, opts);
			if (!existsSync(brain.path)) {
				throw new UsageError(
					`brain ${brain.name} is not checked out at ${brain.path}`,
				);
			}
			const rex = rexBinary();
			const ls = await rexJson(rex, ["ls", "--json"]);
			if (!hasSession(ls, brain.name)) {
				await rexJson(rex, ["new", brain.name, "-c", brain.path, "--json"]);
			}
			const block = newBlock(
				await rexJson(rex, [
					"run",
					"-s",
					brain.name,
					"-c",
					brain.path,
					"--label",
					"dream",
					"--focus=false",
					"--json",
					"--",
					...dreamCommand(brain.name),
				]),
			);
			const { data } = await ctx.client.call(routes.startDreamRun, {
				params: { name: brain.name },
				body: { rex_block: block },
			});
			print(ctx, data);
		}),
	);

	sub("finish", "Mark the brain's newest unfinished dream run finished")
		.addOption(
			new Option("--outcome <outcome>", "how the run ended")
				.choices(DREAM_OUTCOMES)
				.makeOptionMandatory(),
		)
		.action(
			failing(async (opts: BrainOpts & { outcome: DreamOutcome }) => {
				const brain = await brainOf(ctx, opts);
				const { data } = await ctx.client.call(routes.finishDreamRun, {
					params: { name: brain.name },
					body: { outcome: opts.outcome },
				});
				print(ctx, data);
			}),
		);
}
