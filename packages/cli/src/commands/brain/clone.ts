import { routes } from "@uruk/contract";
import type { Command } from "commander";
import { clone } from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { ServerError, UsageError } from "../../errors.js";
import { emit } from "../../output.js";
import { absoluteDir } from "./paths.js";

export function registerBrainClone(brain: Command, ctx: Ctx): void {
	brain
		.command("clone")
		.description("Clone a brain repo and register it")
		.argument("<name>", "brain name")
		.requiredOption("--remote <url>", "git remote to clone")
		.requiredOption("--path <dir>", "where to clone (absent or empty)")
		.option(
			"--sections <list>",
			"comma-separated sections for a sparse (cone) checkout (default: everything)",
		)
		.action(
			async (
				name: string,
				opts: { remote: string; path: string; sections?: string },
			) => {
				await assertUnregistered(ctx, name);
				const path = absoluteDir(ctx, opts.path);
				await clone(opts.remote, path, sectionList(opts.sections));
				const reply = await ctx.client.call(routes.createBrain, {
					body: { name, path, remote: opts.remote },
				});
				emit(ctx.format(), reply, (b) => `Cloned brain ${b.name} into ${path}`);
			},
		);
}

/** Fail before cloning when the name is taken, so a clone is never left unregistered. */
async function assertUnregistered(ctx: Ctx, name: string): Promise<void> {
	try {
		await ctx.client.call(routes.getBrain, { params: { name } });
	} catch (err) {
		if (err instanceof ServerError && err.code === "not_found") return;
		throw err;
	}
	throw new UsageError(`brain ${name} is already registered`);
}

/** `a,b` as a list of sections; `undefined` when not given. */
export function sectionList(value: string | undefined): string[] | undefined {
	if (value === undefined) return undefined;
	const list = value
		.split(",")
		.map((s) => s.trim().replace(/\/+$/, ""))
		.filter((s) => s !== "");
	if (list.length === 0) throw new UsageError("--sections is empty");
	return list;
}
