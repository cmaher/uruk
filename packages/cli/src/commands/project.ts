import { resolve } from "node:path";
import { type Project, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { clearable, exclusive, requireChange } from "../options.js";
import { emit, fields, table } from "../output.js";
import { projectKey } from "../resolve.js";

export function registerProject(program: Command, ctx: Ctx): void {
	const project = program.command("project").description("Manage projects");

	project
		.command("add")
		.description("Add a project")
		.argument("<key>", "project key (ticket ID prefix)")
		.option("--root <dir>", "project root directory (cwd resolution)")
		.option("--name <name>", "display name (default: the key)")
		.action(async (key: string, opts: { root?: string; name?: string }) => {
			const reply = await ctx.client.call(routes.createProject, {
				body: {
					key,
					name: opts.name,
					root_dir:
						opts.root === undefined ? undefined : absolute(ctx, opts.root),
				},
			});
			emit(ctx.format(), reply, (p) => `Created project ${p.key}`);
		});

	project
		.command("list")
		.description("List projects")
		.action(async () => {
			const reply = await ctx.client.call(routes.listProjects);
			emit(ctx.format(), reply, (projects) =>
				projects.length === 0
					? "No projects found."
					: table(
							["KEY", "NAME", "ROOT"],
							projects.map((p) => [p.key, p.name, p.root_dir ?? ""]),
						),
			);
		});

	project
		.command("show")
		.description("Show a project (default: the cwd's project)")
		.argument("[key]", "project key")
		.action(async (key: string | undefined) => {
			const reply = await ctx.client.call(routes.getProject, {
				params: { key: await projectKey(ctx, key) },
			});
			emit(ctx.format(), reply, formatProject);
		});

	exclusive(
		project
			.command("update")
			.description("Update a project's name or root")
			.argument("<key>", "project key")
			.option("--root <dir>", "new root directory")
			.option("--no-root", "clear the root directory")
			.option("--name <name>", "new display name"),
		"root",
		"no-root",
	).action(
		async (key: string, opts: { root?: string | false; name?: string }) => {
			const reply = await ctx.client.call(routes.updateProject, {
				params: { key },
				body: requireChange({
					name: opts.name,
					root_dir: clearable(opts.root && absolute(ctx, opts.root)),
				}),
			});
			emit(ctx.format(), reply, (p) => `Updated project ${p.key}`);
		},
	);

	project
		.command("rename")
		.description("Change a project's key; old ticket IDs keep resolving")
		.argument("<old>", "current key")
		.argument("<new>", "new key")
		.action(async (oldKey: string, newKey: string) => {
			const reply = await ctx.client.call(routes.renameProject, {
				params: { key: oldKey },
				body: { new_key: newKey },
			});
			emit(ctx.format(), reply, (p) => `Renamed project ${oldKey} -> ${p.key}`);
		});
}

function absolute(ctx: Ctx, dir: string): string {
	return resolve(ctx.cwd, dir);
}

function formatProject(p: Project): string {
	return fields([
		["Key", p.key],
		["Name", p.name],
		["Root", p.root_dir],
		["Created", p.created_at],
		["Updated", p.updated_at],
	]);
}
