import { type Brain, routes } from "@uruk/contract";
import type { Command } from "commander";
import { hasRemote, sync } from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { UsageError } from "../../errors.js";
import { emitLocal } from "../../output.js";

interface SyncResult {
	brain: string;
	status: "synced" | "skipped";
	note?: string;
}

export function registerBrainSync(brain: Command, ctx: Ctx): void {
	brain
		.command("sync")
		.description(
			"Pull (rebase) and push brains, then reindex; stops on a conflict",
		)
		.argument("[name]", "brain name")
		.option("--all", "every registered brain")
		.action(async (name: string | undefined, opts: { all?: true }) => {
			if ((name === undefined) === (opts.all === undefined)) {
				throw new UsageError("pass a brain name or --all");
			}
			const brains =
				name === undefined
					? (await ctx.client.call(routes.listBrains)).data
					: [
							(await ctx.client.call(routes.getBrain, { params: { name } }))
								.data,
						];
			const results: SyncResult[] = [];
			for (const b of brains) {
				const result = await syncOne(ctx, b);
				results.push(result);
				if (ctx.format() === "text") process.stdout.write(`${line(result)}\n`);
			}
			if (ctx.format() === "json") emitLocal("json", results, () => "");
		});
}

/** A conflict throws (exit 1) and stops before the remaining brains. */
async function syncOne(ctx: Ctx, b: Brain): Promise<SyncResult> {
	if (!(await hasRemote(b.path))) {
		return { brain: b.name, status: "skipped", note: "no git remote" };
	}
	await sync(b.path);
	await ctx.client.call(routes.reindexBrains, { body: { brain: b.name } });
	return { brain: b.name, status: "synced" };
}

function line(r: SyncResult): string {
	return `${r.brain}: ${r.status}${r.note ? ` (${r.note})` : ""}`;
}
