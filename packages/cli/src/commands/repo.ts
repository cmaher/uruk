import { routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { nonEmpty } from "../options.js";
import { emit, table } from "../output.js";
import { projectKey } from "../resolve.js";

const PROJECT_FLAG = [
	"-p, --project <key>",
	"project key (default: the cwd's project)",
	nonEmpty,
] as const;

export function registerRepo(program: Command, ctx: Ctx): void {
	const repo = program.command("repo").description("Manage a project's repos");

	repo
		.command("add")
		.description("Add a repo to a project")
		.argument("<name>", "repo name")
		.option(
			"--path <rel>",
			"path relative to the project root (default: the name)",
		)
		.option(...PROJECT_FLAG)
		.action(async (name: string, opts: { path?: string; project?: string }) => {
			const key = await projectKey(ctx, opts.project);
			const reply = await ctx.client.call(routes.createRepo, {
				params: { key },
				body: { name, path: opts.path },
			});
			emit(ctx.format(), reply, (r) => `Added repo ${r.name} to ${r.project}`);
		});

	repo
		.command("list")
		.description("List a project's repos")
		.option(...PROJECT_FLAG)
		.action(async (opts: { project?: string }) => {
			const key = await projectKey(ctx, opts.project);
			const reply = await ctx.client.call(routes.listRepos, {
				params: { key },
			});
			emit(ctx.format(), reply, (repos) =>
				repos.length === 0
					? `No repos in ${key}.`
					: table(
							["NAME", "PATH"],
							repos.map((r) => [r.name, r.path]),
						),
			);
		});

	repo
		.command("remove")
		.description("Remove a repo from a project")
		.argument("<name>", "repo name")
		.option(...PROJECT_FLAG)
		.action(async (name: string, opts: { project?: string }) => {
			const key = await projectKey(ctx, opts.project);
			const reply = await ctx.client.call(routes.deleteRepo, {
				params: { key, name },
			});
			emit(
				ctx.format(),
				reply,
				(r) => `Removed repo ${r.name} from ${r.project}`,
			);
		});
}
