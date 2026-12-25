import { type Brain, routes } from "@uruk/contract";
import type { Command } from "commander";
import {
	assertSettled,
	changedPaths,
	commitAll,
	hasRemote,
	lastWritten,
	sync,
} from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { UsageError } from "../../errors.js";
import { emitLocal } from "../../output.js";

/** `--auto` leaves notes alone until nobody has written to them for this long. */
const QUIET_MS = 2 * 60_000;

interface SyncResult {
	brain: string;
	status: "synced" | "skipped";
	note?: string;
}

interface SyncOptions {
	all?: true;
	auto?: true;
}

export function registerBrainSync(brain: Command, ctx: Ctx): void {
	brain
		.command("sync")
		.description(
			"Commit every change in brains, pull (rebase), push, then reindex; stops on a conflict",
		)
		.argument("[name]", "brain name")
		.option("--all", "every registered brain")
		.option(
			"--auto",
			"for the background job: skip a brain being edited or dreamed, and undo a conflicting pull",
		)
		.action(async (name: string | undefined, opts: SyncOptions) => {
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
				const result = await syncOne(ctx, b, opts.auto === true);
				results.push(result);
				if (ctx.format() === "text") {
					const at = opts.auto ? `${new Date().toISOString()} ` : "";
					process.stdout.write(`${at}${line(result)}\n`);
				}
			}
			if (ctx.format() === "json") emitLocal("json", results, () => "");
		});
}

/** A conflict throws (exit 1) and stops before the remaining brains. */
async function syncOne(ctx: Ctx, b: Brain, auto: boolean): Promise<SyncResult> {
	if (!(await hasRemote(b.path))) {
		return { brain: b.name, status: "skipped", note: "no git remote" };
	}
	await assertSettled(b.path);
	const changed = await changedPaths(b.path);
	const busy = auto ? busyNote(b.path, changed) : undefined;
	if (busy) return { brain: b.name, status: "skipped", note: busy };
	if (changed.length > 0) await commitAll(b.path, changed);
	await sync(b.path, { abortOnConflict: auto });
	await ctx.client.call(routes.reindexBrains, { body: { brain: b.name } });
	return { brain: b.name, status: "synced" };
}

/** Why the background job should leave a brain with these changes for later. */
function busyNote(dir: string, changed: readonly string[]): string | undefined {
	// A dream run commits its own edits, together with its report, when it ends.
	if (changed.some((p) => p.startsWith(".dream/"))) {
		return "a dream run is not committed";
	}
	if (Date.now() - lastWritten(dir, changed) < QUIET_MS) {
		return "notes were just edited";
	}
	return undefined;
}

function line(r: SyncResult): string {
	return `${r.brain}: ${r.status}${r.note ? ` (${r.note})` : ""}`;
}
