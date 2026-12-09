import { type Brain, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { clearable, exclusive, requireChange } from "../../options.js";
import { emit, fields, table } from "../../output.js";
import { absoluteDir, brainPath, DEFAULT_BRAIN_HELP } from "./paths.js";

export function registerBrainCrud(brain: Command, ctx: Ctx): void {
	const dir = (value: string | undefined) =>
		value === undefined ? undefined : absoluteDir(ctx, value);

	brain
		.command("list")
		.description("List brains")
		.action(async () => {
			const reply = await ctx.client.call(routes.listBrains);
			emit(ctx.format(), reply, (brains) =>
				brains.length === 0
					? "No brains found."
					: table(
							["NAME", "PATH", "DEFAULT FOR"],
							brains.map((b) => [b.name, b.path, b.default_for ?? ""]),
						),
			);
		});

	brain
		.command("show")
		.description("Show a brain")
		.argument("<name>", "brain name")
		.action(async (name: string) => {
			const reply = await ctx.client.call(routes.getBrain, {
				params: { name },
			});
			emit(ctx.format(), reply, formatBrain);
		});

	brain
		.command("add")
		.description("Register a brain (does not create or clone files)")
		.argument("<name>", "brain name")
		.option("--path <dir>", DEFAULT_BRAIN_HELP)
		.option("--remote <url>", "git remote")
		.option(
			"--default-for <dir>",
			"projects rooted under this dir default to this brain",
		)
		.action(
			async (
				name: string,
				opts: { path?: string; remote?: string; defaultFor?: string },
			) => {
				const reply = await ctx.client.call(routes.createBrain, {
					body: {
						name,
						path: await brainPath(ctx, opts.path),
						remote: opts.remote,
						default_for: dir(opts.defaultFor),
					},
				});
				emit(ctx.format(), reply, (b) => `Added brain ${b.name}`);
			},
		);

	const update = brain
		.command("update")
		.description("Update a brain's path, remote or default_for")
		.argument("<name>", "brain name")
		.option("--path <dir>", "new working tree path")
		.option("--remote <url>", "git remote")
		.option("--no-remote", "clear the git remote")
		.option(
			"--default-for <dir>",
			"projects rooted under this dir default here",
		)
		.option("--no-default-for", "clear default_for");
	exclusive(update, "remote", "no-remote");
	exclusive(update, "default-for", "no-default-for").action(
		async (
			name: string,
			opts: {
				path?: string;
				remote?: string | false;
				defaultFor?: string | false;
			},
		) => {
			const reply = await ctx.client.call(routes.updateBrain, {
				params: { name },
				body: requireChange({
					path: dir(opts.path),
					remote: clearable(opts.remote),
					default_for: clearable(opts.defaultFor && dir(opts.defaultFor)),
				}),
			});
			emit(ctx.format(), reply, (b) => `Updated brain ${b.name}`);
		},
	);

	brain
		.command("remove")
		.description("Unregister a brain (never deletes files)")
		.argument("<name>", "brain name")
		.action(async (name: string) => {
			const reply = await ctx.client.call(routes.deleteBrain, {
				params: { name },
			});
			emit(ctx.format(), reply, (b) => `Removed brain ${b.name}`);
		});
}

function formatBrain(b: Brain): string {
	return fields([
		["Name", b.name],
		["Path", b.path],
		["Remote", b.remote],
		["Default for", b.default_for],
		["Created", b.created_at],
		["Updated", b.updated_at],
	]);
}
