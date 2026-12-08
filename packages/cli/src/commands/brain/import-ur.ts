import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type Brain, routes } from "@uruk/contract";
import type { Command } from "commander";
import { git, hasChanges, hasCommit } from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { FailedError, ServerError, UsageError } from "../../errors.js";
import { emitLocal } from "../../output.js";
import { addPointer } from "../project-init.js";
import { absoluteDir } from "./paths.js";

/** ur project keys whose brains go to `ydn`; every other key goes to `main`. */
const YDN_KEYS = new Set(["gs", "gg", "sb"]);

type Action = "import" | "imported" | "already imported" | "skipped";
type ProjectAction = "set" | "unchanged" | "none";

interface Item {
	key: string;
	source: string;
	/** Absent when the source is skipped before a target is picked. */
	brain?: string;
	section: string;
	action: Action;
	/** Whether the uruk project `key` gets this brain (`set` is planned under `--dry-run`). */
	project: ProjectAction;
	note?: string;
}

interface Opts {
	urHome?: string;
	map?: string[];
	dryRun?: true;
}

export function registerBrainImportUr(brain: Command, ctx: Ctx): void {
	brain
		.command("import-ur")
		.description(
			"Import ur project brains (<ur-home>/projects/<key>/brain) into brain sections projects/<key> with history; sources are only read",
		)
		.option("--ur-home <dir>", "ur home directory", "~/.ur")
		.option(
			"--map <key=brain...>",
			"target brain per key (default: gs, gg, sb -> ydn; others -> main)",
		)
		.option("--dry-run", "print the plan and change nothing")
		.action(async (opts: Opts) => {
			const items = await importUr(ctx, opts);
			emitLocal(ctx.format(), { dry_run: opts.dryRun === true, items }, (d) =>
				d.items.length === 0
					? "No ur brains found."
					: d.items.map(line).join("\n"),
			);
		});
}

async function importUr(ctx: Ctx, opts: Opts): Promise<Item[]> {
	const urHome = absoluteDir(ctx, opts.urHome ?? "~/.ur");
	const map = parseMap(opts.map ?? []);
	const projectsDir = join(urHome, "projects");
	if (!existsSync(projectsDir)) {
		throw new UsageError(`${projectsDir} does not exist`);
	}

	const brains = new Map(
		(await ctx.client.call(routes.listBrains)).data.map((b) => [b.name, b]),
	);
	const items: Item[] = [];
	for (const key of readdirSync(projectsDir).sort()) {
		const source = join(projectsDir, key, "brain");
		if (!existsSync(source)) continue;
		items.push(await planOne(key, source, map.get(key), brains));
	}
	assertTargets(items, brains);

	const pending = items.filter((i) => i.action === "import");
	for (const name of new Set(pending.map((i) => i.brain as string))) {
		const path = (brains.get(name) as Brain).path;
		if (await hasChanges(path, ["."])) {
			throw new UsageError(
				`brain ${name} (${path}) has uncommitted changes; commit or discard them first`,
			);
		}
	}

	for (const item of items) {
		if (item.brain === undefined) continue;
		if (!opts.dryRun && item.action === "import") {
			await importOne(item, brains.get(item.brain) as Brain);
			item.action = "imported";
		}
		item.project = await projectBrain(ctx, item, opts.dryRun === true);
	}
	return items;
}

/** `key=brain` pairs; a key given twice is a usage error. */
function parseMap(pairs: readonly string[]): Map<string, string> {
	const map = new Map<string, string>();
	for (const pair of pairs) {
		const match = /^([^=\s]+)=([^=\s]+)$/.exec(pair);
		if (match === null) {
			throw new UsageError(`--map ${pair}: expected key=brain`);
		}
		const [, key, brain] = match as unknown as [string, string, string];
		if (map.has(key)) throw new UsageError(`--map gives ${key} twice`);
		map.set(key, brain);
	}
	return map;
}

/** Reads the source (read-only git commands) and the target's HEAD to pick an action. */
async function planOne(
	key: string,
	source: string,
	mapped: string | undefined,
	brains: Map<string, Brain>,
): Promise<Item> {
	const section = `projects/${key}`;
	const base = { key, source, section, project: "none" as const };
	if (!(await isRepoRoot(source))) {
		return { ...base, action: "skipped", note: "not a git repo" };
	}
	if (!(await hasCommit(source))) {
		return { ...base, action: "skipped", note: "no commits" };
	}
	const brain = mapped ?? (YDN_KEYS.has(key) ? "ydn" : "main");
	const target = brains.get(brain);
	if (target !== undefined && (await hasPath(target.path, section))) {
		return { ...base, brain, action: "already imported" };
	}
	const dirty = await sourceDirty(source);
	return {
		...base,
		brain,
		action: "import",
		...(dirty ? { note: "uncommitted changes are not imported" } : {}),
	};
}

/** Fails before any change when a target brain is not registered. */
function assertTargets(items: Item[], brains: Map<string, Brain>): void {
	const missing = new Set<string>();
	for (const i of items) {
		if (i.brain !== undefined && !brains.has(i.brain)) missing.add(i.brain);
	}
	if (missing.size > 0) {
		throw new UsageError(
			`target brains not registered: ${[...missing].sort().join(", ")} (register them with \`uruk brain add\` or \`uruk brain clone\`, or use --map)`,
		);
	}
}

/**
 * `git subtree add` fetches the source's HEAD into the target (the source is
 * only read), then the section pointer is folded into the same commit.
 */
async function importOne(item: Item, brain: Brain): Promise<void> {
	await git(
		brain.path,
		"subtree",
		"add",
		`--prefix=${item.section}`,
		"-m",
		`brain: import ${item.key} from ur`,
		item.source,
		"HEAD",
	);
	if (addPointer(brain.path, item.key, item.section) === "done") {
		await git(brain.path, "add", "--", "CLAUDE.md");
		await git(brain.path, "commit", "--amend", "--no-edit");
	}
}

/** Gives the uruk project `key` the target brain unless it has one already. */
async function projectBrain(
	ctx: Ctx,
	item: Item,
	dryRun: boolean,
): Promise<ProjectAction> {
	let project: { brain: string | null };
	try {
		project = (
			await ctx.client.call(routes.getProject, { params: { key: item.key } })
		).data;
	} catch (err) {
		if (err instanceof ServerError && err.code === "not_found") return "none";
		throw err;
	}
	if (project.brain !== null) return "unchanged";
	if (!dryRun) {
		await ctx.client.call(routes.updateProject, {
			params: { key: item.key },
			body: { brain: item.brain },
		});
	}
	return "set";
}

/** Whether `dir` is itself a work tree root, not just inside some other repo. */
async function isRepoRoot(dir: string): Promise<boolean> {
	const top = await gitOrNull(dir, "rev-parse", "--show-toplevel");
	return top !== null && realpathSync(top.trim()) === realpathSync(dir);
}

/** Whether `path` exists at HEAD (false when there is no HEAD); works in sparse checkouts. */
async function hasPath(dir: string, path: string): Promise<boolean> {
	return (await gitOrNull(dir, "cat-file", "-e", `HEAD:${path}`)) !== null;
}

/** `--no-optional-locks` keeps `status` from refreshing the source's index. */
async function sourceDirty(dir: string): Promise<boolean> {
	const status = await git(dir, "--no-optional-locks", "status", "--porcelain");
	return status.trim() !== "";
}

async function gitOrNull(dir: string, ...args: string[]) {
	try {
		return await git(dir, ...args);
	} catch (err) {
		if (err instanceof FailedError) return null;
		throw err;
	}
}

function line(i: Item): string {
	const target = i.brain === undefined ? "" : ` -> ${i.brain}:${i.section}`;
	const project =
		i.project === "set" ? `; project ${i.key} brain -> ${i.brain}` : "";
	const note = i.note === undefined ? "" : ` (${i.note})`;
	return `${i.key}: ${i.source}${target}: ${i.action}${note}${project}`;
}
