import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createBrainRequest, routes } from "@uruk/contract";
import type { Command } from "commander";
import { clone } from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { orNotFound, UsageError } from "../../errors.js";
import { emit } from "../../output.js";
import { brainPath } from "./paths.js";

export function registerBrainClone(brain: Command, ctx: Ctx): void {
	brain
		.command("clone")
		.description("Clone a brain repo and register it")
		.argument("<name>", "brain name")
		.requiredOption("--remote <url>", "git remote to clone")
		.option(
			"--path <dir>",
			"where to clone, absent or empty (default: $URUK_HOME/brain, i.e. ~/.uruk/brain)",
		)
		.option(
			"--sections <list>",
			"comma-separated sections for a sparse (cone) checkout (default: everything)",
		)
		.action(
			async (
				name: string,
				opts: { remote: string; path?: string; sections?: string },
			) => {
				const path = await brainPath(ctx, opts.path);
				const body = createBrainRequest.safeParse({
					name,
					path,
					remote: opts.remote,
				});
				if (!body.success) {
					throw new UsageError(
						body.error.issues.map((i) => i.message).join("; "),
					);
				}
				await assertUnregistered(ctx, name);
				const existed = existsSync(path);
				await clone(opts.remote, path, sectionList(opts.sections));
				const reply = await ctx.client
					.call(routes.createBrain, { body: body.data })
					.catch((err: unknown) => {
						removeClone(path, existed);
						throw err;
					});
				emit(ctx.format(), reply, (b) => `Cloned brain ${b.name} into ${path}`);
			},
		);
}

/** Undoes this run's clone: the dir was absent or empty before it. */
function removeClone(path: string, existed: boolean): void {
	const targets = existed
		? readdirSync(path).map((entry) => join(path, entry))
		: [path];
	for (const target of targets)
		rmSync(target, { recursive: true, force: true });
}

/** Fail before cloning when the name is taken, so a clone is never left unregistered. */
async function assertUnregistered(ctx: Ctx, name: string): Promise<void> {
	const reply = await orNotFound(
		ctx.client.call(routes.getBrain, { params: { name } }),
	);
	if (reply === null) return;
	throw new UsageError(`brain ${name} is already registered`);
}

/** `a,b` as a list of sections; `undefined` when not given. */
function sectionList(value: string | undefined): string[] | undefined {
	if (value === undefined) return undefined;
	const list = value
		.split(",")
		.map((s) => s.trim().replace(/\/+$/, ""))
		.filter((s) => s !== "");
	if (list.length === 0) throw new UsageError("--sections is empty");
	return list;
}
