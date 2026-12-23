import { type Project, type ProjectDeletion, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { clearable, exclusive, requireChange } from "../options.js";
import { emit, fields, table } from "../output.js";
import { projectKey } from "../resolve.js";
import { absoluteDir } from "./brain/paths.js";
import { registerProjectInit } from "./project-init.js";

export function registerProject(program: Command, ctx: Ctx): void {
	const project = program.command("project").description("Manage projects");
	registerProjectInit(project, ctx);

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
						opts.root === undefined ? undefined : absoluteDir(ctx, opts.root),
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
							["KEY", "NAME", "ROOT", "ARCHIVED"],
							projects.map((p) => [
								p.key,
								p.name,
								p.root_dir ?? "",
								p.archived_at?.slice(0, 10) ?? "",
							]),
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

	const update = project
		.command("update")
		.description("Update a project's name, root or brain")
		.argument("<key>", "project key")
		.option("--root <dir>", "new root directory")
		.option("--no-root", "clear the root directory")
		.option("--name <name>", "new display name")
		.option("--brain <name>", "brain holding the project's knowledge")
		.option("--no-brain", "clear the brain (and its section)")
		.option(
			"--section <rel>",
			"section path inside the brain (default: projects/<key>)",
		);
	exclusive(update, "root", "no-root");
	exclusive(update, "brain", "no-brain").action(
		async (
			key: string,
			opts: {
				root?: string | false;
				name?: string;
				brain?: string | false;
				section?: string;
			},
		) => {
			const reply = await ctx.client.call(routes.updateProject, {
				params: { key },
				body: requireChange({
					name: opts.name,
					root_dir: clearable(opts.root && absoluteDir(ctx, opts.root)),
					brain: clearable(opts.brain),
					brain_section: opts.section,
				}),
			});
			emit(ctx.format(), reply, (p) => `Updated project ${p.key}`);
		},
	);

	for (const [name, archived] of [
		["archive", true],
		["unarchive", false],
	] as const) {
		project
			.command(name)
			.description(
				archived
					? "Archive a project: hidden from the web UI's pickers; tickets keep working"
					: "Unarchive a project",
			)
			.argument("<key>", "project key")
			.action(async (key: string) => {
				const reply = await ctx.client.call(routes.updateProject, {
					params: { key },
					body: { archived },
				});
				emit(
					ctx.format(),
					reply,
					(p) => `${archived ? "Archived" : "Unarchived"} project ${p.key}`,
				);
			});
	}

	project
		.command("delete")
		.description(
			"Delete an archived project and its tickets for good; without --confirm <key>, print what would go and exit 2",
		)
		.argument("<key>", "project key")
		.option("--confirm <key>", "the project key again, to really delete")
		.action(async (key: string, opts: { confirm?: string }) => {
			if (opts.confirm === key) {
				const reply = await ctx.client.call(routes.deleteProject, {
					params: { key },
				});
				emit(ctx.format(), reply, (d) => `Deleted ${formatDeletion(d)}`);
				return;
			}
			const reply = await ctx.client.call(routes.projectDeletion, {
				params: { key },
			});
			emit(ctx.format(), reply, (d) => `Would delete ${formatDeletion(d)}`);
			throw new UsageError(
				`nothing deleted; pass --confirm ${key} to delete project ${key}`,
			);
		});

	project
		.command("rename")
		.description("Change a project's key; old IDs keep resolving")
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

function formatProject(p: Project): string {
	return fields([
		["Key", p.key],
		["Name", p.name],
		["Root", p.root_dir],
		["Brain", p.brain],
		["Section", p.brain_section],
		["Brain dir", p.brain_dir],
		["Archived", p.archived_at],
		["Created", p.created_at],
		["Updated", p.updated_at],
	]);
}

function formatDeletion(d: ProjectDeletion): string {
	return `project ${d.key}: ${d.tickets} tickets, ${d.edges} edges, ${d.activities} activities, ${d.meta} meta, ${d.aliases} aliases, ${d.repos} repos; ${d.unparented} children in other projects become top-level, ${d.features} features, ${d.roadmaps} roadmaps and ${d.ideas} ideas become general`;
}
