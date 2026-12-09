import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type Brain, routes } from "@uruk/contract";
import type { Command } from "commander";
import { git } from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { FailedError, ServerError, UsageError } from "../../errors.js";
import { emitLocal } from "../../output.js";
import { absoluteDir } from "./paths.js";

/** ur project keys whose brains go to `ydn`; every other key goes to `main`. */
const YDN_KEYS = new Set(["gs", "gg", "sb"]);

type Action =
	| "import"
	| "imported"
	| "already imported"
	| "conflict"
	| "skipped";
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
	notes: string[];
}

interface Opts {
	urHome?: string;
	map?: string[];
	dryRun?: true;
}

/** Per target brain: no commits yet (seed first), uncommitted changes. */
interface TargetState {
	brain: Brain;
	empty: boolean;
	dirty: boolean;
}

export function registerBrainImportUr(brain: Command, ctx: Ctx): void {
	brain
		.command("import-ur")
		.description(
			"Import ur project brains (<ur-home>/projects/<key>/brain) into brain sections projects/<key>; sources are only read. History: each import is a `git subtree add` merge whose second parent is the source HEAD, so `git blame` and `git log <merge>^2` reach the source commits (a path-limited `git log -- projects/<key>` does not)",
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
			const conflicts = items.filter((i) => i.action === "conflict");
			if (conflicts.length > 0) {
				throw new FailedError(
					`sections not imported because they already exist: ${conflicts.map((i) => `${i.brain}:${i.section}`).join(", ")}`,
				);
			}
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
		items.push(await sourceItem(key, source, map.get(key)));
	}
	for (const key of map.keys()) {
		if (!items.some((i) => i.key === key)) {
			process.stderr.write(
				`warning: --map ${key}: no ur brain at ${join(projectsDir, key, "brain")}\n`,
			);
		}
	}
	assertTargets(items, brains);

	const targets = new Map<string, TargetState>();
	for (const item of items) {
		if (item.brain === undefined) continue;
		let target = targets.get(item.brain);
		if (target === undefined) {
			target = await targetState(brains.get(item.brain) as Brain);
			targets.set(item.brain, target);
		}
		await planTarget(item, target);
	}
	for (const t of targets.values()) {
		if (
			t.dirty &&
			items.some((i) => i.brain === t.brain.name && i.action === "import")
		) {
			throw new UsageError(
				`brain ${t.brain.name} (${t.brain.path}) has uncommitted changes; commit or discard them first`,
			);
		}
	}

	for (const item of items) {
		if (item.brain === undefined || item.action === "conflict") continue;
		const target = targets.get(item.brain) as TargetState;
		if (!opts.dryRun) await apply(item, target);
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

/** Reads the source (read-only git commands) and picks its target brain. */
async function sourceItem(
	key: string,
	source: string,
	mapped: string | undefined,
): Promise<Item> {
	const item: Item = {
		key,
		source,
		section: `projects/${key}`,
		action: "skipped",
		project: "none",
		notes: [],
	};
	const top = await read(source, "rev-parse", "--show-toplevel");
	if (top === null) return { ...item, notes: ["not a git repo"] };
	if (realpathSync(top.trim()) !== realpathSync(source)) {
		return { ...item, notes: [`inside another repository (${top.trim()})`] };
	}
	if ((await read(source, "rev-parse", "--verify", "-q", "HEAD")) === null) {
		return { ...item, notes: ["no commits"] };
	}
	const status = await read(source, "status", "--porcelain");
	return {
		...item,
		brain: mapped ?? (YDN_KEYS.has(key) ? "ydn" : "main"),
		action: "import",
		notes: status?.trim() ? ["uncommitted changes are not imported"] : [],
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

async function targetState(brain: Brain): Promise<TargetState> {
	const head = await read(brain.path, "rev-parse", "--verify", "-q", "HEAD");
	const status = await read(
		brain.path,
		"status",
		"--porcelain",
		"--untracked-files=all",
	);
	if (status === null)
		throw new UsageError(
			`brain ${brain.name} (${brain.path}) is not a git repo`,
		);
	return { brain, empty: head === null, dirty: status.trim() !== "" };
}

/**
 * Only a commit carrying git subtree's `git-subtree-dir: projects/<key>`
 * trailer counts as a prior import; a section of other origin is a conflict.
 */
async function planTarget(item: Item, target: TargetState): Promise<void> {
	if (target.empty) {
		item.notes.push(
			`seed: ${target.brain.name} has no commits; a root commit with CLAUDE.md comes first`,
		);
		return;
	}
	const dir = target.brain.path;
	const escaped = item.section.replace(/[.[\]*^$\\+?(){}|]/g, "\\$&");
	const imported = await read(
		dir,
		"log",
		"-1",
		"--format=%H",
		"-E",
		`--grep=^git-subtree-dir: ${escaped}/*$`,
		"HEAD",
	);
	if (imported?.trim()) {
		item.action = "already imported";
		if ((await pointer(dir, item)).present) return;
		item.notes.push(
			target.dirty
				? "index pointer missing; not added because the brain has uncommitted changes"
				: "index pointer missing; adds it",
		);
		return;
	}
	if ((await read(dir, "cat-file", "-e", `HEAD:${item.section}`)) !== null) {
		item.action = "conflict";
		item.notes.push(
			`${item.section} exists but was not imported from ur; move or remove it, or use --map`,
		);
	}
}

/** Seeds an empty target once, imports (merge commit), then adds the pointer as its own commit. */
async function apply(item: Item, target: TargetState): Promise<void> {
	const dir = target.brain.path;
	if (item.action === "import") {
		if (target.empty) {
			const index = join(dir, "CLAUDE.md");
			if (!existsSync(index)) writeFileSync(index, `# ${target.brain.name}\n`);
			await git(dir, "add", "--", "CLAUDE.md");
			await git(dir, "commit", "-m", `brain: seed ${target.brain.name}`);
			target.empty = false;
		}
		// The reads skip index refreshes; stale stat data would make subtree see modifications.
		await git(dir, "update-index", "-q", "--refresh");
		await git(
			dir,
			"subtree",
			"add",
			`--prefix=${item.section}`,
			"-m",
			`brain: import ${item.key} from ur`,
			item.source,
			"HEAD",
		);
		const split = await git(dir, "rev-parse", "HEAD^2");
		item.notes.push(
			`history: source HEAD ${split.trim().slice(0, 12)} is the import merge's second parent`,
		);
		item.action = "imported";
	} else if (item.action !== "already imported" || target.dirty) return;
	const p = await pointer(dir, item);
	if (p.present) return;
	const index = join(dir, "CLAUDE.md");
	const text = existsSync(index) ? readFileSync(index, "utf8") : "";
	const sep = text === "" || text.endsWith("\n") ? "" : "\n";
	appendFileSync(index, `${sep}- [${item.key}](${p.target})\n`);
	await git(dir, "add", "--", "CLAUDE.md");
	await git(dir, "commit", "-m", `brain: index ${item.key}`, "--", "CLAUDE.md");
}

/** The pointer target (`<section>/CLAUDE.md` when it exists at HEAD, else `<section>/`) and whether the top index has a pointer. */
async function pointer(
	dir: string,
	item: Item,
): Promise<{ target: string; present: boolean }> {
	const index = join(dir, "CLAUDE.md");
	const text = existsSync(index) ? readFileSync(index, "utf8") : "";
	const file = `${item.section}/CLAUDE.md`;
	const hasFile = (await read(dir, "cat-file", "-e", `HEAD:${file}`)) !== null;
	return {
		target: hasFile ? file : `${item.section}/`,
		present: text.includes(`(${file})`) || text.includes(`(${item.section}/)`),
	};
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
	if (project.brain !== null) {
		if (project.brain !== item.brain) {
			item.notes.push(
				`project ${item.key} keeps brain ${project.brain}, not ${item.brain}`,
			);
		}
		return "unchanged";
	}
	if (!dryRun) {
		await ctx.client.call(routes.updateProject, {
			params: { key: item.key },
			body: { brain: item.brain },
		});
	}
	return "set";
}

/** A read-only git command (`--no-optional-locks`, so no index refresh); `null` on a non-zero exit. */
async function read(dir: string, ...args: string[]): Promise<string | null> {
	try {
		return await git(dir, "--no-optional-locks", ...args);
	} catch (err) {
		if (err instanceof FailedError) return null;
		throw err;
	}
}

function line(i: Item): string {
	const target = i.brain === undefined ? "" : ` -> ${i.brain}:${i.section}`;
	const project =
		i.project === "set" ? `; project ${i.key} brain -> ${i.brain}` : "";
	const notes = i.notes.length === 0 ? "" : ` (${i.notes.join("; ")})`;
	return `${i.key}: ${i.source}${target}: ${i.action}${notes}${project}`;
}
