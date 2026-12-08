import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { type Brain, type Project, routes } from "@uruk/contract";
import type { Command } from "commander";
import {
	aheadOfUpstream,
	covers,
	exec,
	git,
	hasChanges,
	hasCommit,
	hasRemote,
	isRepo,
	sections,
	setSections,
} from "../brain-git.js";
import type { Ctx } from "../context.js";
import { FailedError, ServerError } from "../errors.js";
import { emitLocal } from "../output.js";
import { absoluteDir } from "./brain/paths.js";

type Status = "done" | "already done" | "skipped" | "failed";

interface Step {
	step: string;
	status: Status;
	note?: string;
}

interface InitOpts {
	root?: string;
	brain?: string;
	github?: true;
	name?: string;
}

export function registerProjectInit(project: Command, ctx: Ctx): void {
	project
		.command("init")
		.description(
			"Set up a project in one idempotent step: git, GitHub, registration, brain section",
		)
		.argument("<key>", "project key")
		.option("--root <dir>", "project root (default: cwd)")
		.option("--brain <name>", "brain (default: the brain for the root)")
		.option("--github", "create a private GitHub repo with gh if no origin")
		.option("--name <name>", "display name for a new project")
		.action(async (key: string, opts: InitOpts) => {
			const steps: Step[] = [];
			const report = (s: Step) => {
				steps.push(s);
				if (ctx.format() === "text") process.stdout.write(`${line(s)}\n`);
			};
			await init(ctx, key, opts, report);
			if (ctx.format() === "json") emitLocal("json", steps, () => "");
			const failed = steps.find((s) => s.status === "failed");
			if (failed) throw new FailedError(`${failed.step}: ${failed.note}`);
		});
}

function line(s: Step): string {
	return `${s.step}: ${s.status}${s.note ? ` (${s.note})` : ""}`;
}

async function init(
	ctx: Ctx,
	key: string,
	opts: InitOpts,
	report: (s: Step) => void,
): Promise<void> {
	const dir = absoluteDir(ctx, opts.root ?? ".");
	mkdirSync(dir, { recursive: true });
	const root = realpathSync(dir);
	if (await isRepo(root)) report({ step: "git repo", status: "already done" });
	else {
		await git(root, "init");
		report({ step: "git repo", status: "done" });
	}
	if (opts.github) report(await github(root));

	const project = await registerProject(ctx, key, root, opts, report);
	const picked = await pickBrain(ctx, project, opts.brain, report);
	if (picked === null) return;
	const section = picked.project.brain_section ?? `projects/${key}`;
	await scaffold(picked.brain, key, section, report);
}

async function github(root: string): Promise<Step> {
	const step = "github repo";
	if (await hasRemote(root, "origin")) return { step, status: "already done" };
	const args = [
		"repo",
		"create",
		basename(root),
		"--private",
		"--source",
		root,
	];
	// gh cannot push a repo without commits.
	if (await hasCommit(root)) args.push("--push");
	await exec("gh", args, root);
	return { step, status: "done" };
}

async function registerProject(
	ctx: Ctx,
	key: string,
	root: string,
	opts: InitOpts,
	report: (s: Step) => void,
): Promise<Project> {
	const step = "project";
	const existing = await getProject(ctx, key);
	if (existing === null) {
		const { data } = await ctx.client.call(routes.createProject, {
			body: { key, name: opts.name, root_dir: root },
		});
		report({ step, status: "done" });
		return data;
	}
	if (existing.root_dir === root) {
		report({ step, status: "already done" });
		return existing;
	}
	const { data } = await ctx.client.call(routes.updateProject, {
		params: { key },
		body: { root_dir: root },
	});
	report({ step, status: "done", note: `root moved to ${root}` });
	return data;
}

async function getProject(ctx: Ctx, key: string): Promise<Project | null> {
	try {
		return (await ctx.client.call(routes.getProject, { params: { key } })).data;
	} catch (err) {
		if (err instanceof ServerError && err.code === "not_found") return null;
		throw err;
	}
}

/** `--brain`, else the project's brain, else the brain for its root; sets it on the project. */
async function pickBrain(
	ctx: Ctx,
	project: Project,
	flag: string | undefined,
	report: (s: Step) => void,
): Promise<{ brain: Brain; project: Project } | null> {
	const step = "brain";
	const name = flag ?? project.brain;
	const brain =
		name === null
			? (
					await ctx.client.call(routes.resolveBrain, {
						query: { root: project.root_dir ?? process.cwd() },
					})
				).data
			: (await ctx.client.call(routes.getBrain, { params: { name } })).data;
	if (brain === null) {
		report({
			step,
			status: "skipped",
			note: "no brain for this root; pass --brain",
		});
		return null;
	}
	if (project.brain === brain.name) {
		report({ step, status: "already done", note: brain.name });
		return { brain, project };
	}
	const { data } = await ctx.client.call(routes.updateProject, {
		params: { key: project.key },
		body: { brain: brain.name },
	});
	report({ step, status: "done", note: brain.name });
	return { brain, project: data };
}

const TEMPLATES: Record<string, (key: string) => string> = {
	"CLAUDE.md": (key) =>
		`# ${key}\n\nProject knowledge for ${key}.\n\n- [reference](reference/CLAUDE.md): durable facts, architecture and decisions\n- [working](working/CLAUDE.md): in-progress working context\n`,
	"reference/CLAUDE.md": (key) =>
		`# ${key} reference\n\nDurable knowledge: architecture, decisions, domain facts.\n`,
	"working/CLAUDE.md": (key) =>
		`# ${key} working\n\nTransient in-progress context, one file per stream.\n`,
};

/** Sparse set, section files, top index pointer, commit and push. */
async function scaffold(
	brain: Brain,
	key: string,
	section: string,
	report: (s: Step) => void,
): Promise<void> {
	const dir = brain.path;
	const set = await sections(dir);
	if (set === null || covers(set, section)) {
		report({ step: "sparse set", status: "already done" });
	} else {
		await setSections(dir, [...set, section]);
		report({ step: "sparse set", status: "done" });
	}

	const files: string[] = [];
	let created = false;
	for (const [name, template] of Object.entries(TEMPLATES)) {
		const rel = `${section}/${name}`;
		files.push(rel);
		const path = join(dir, rel);
		if (existsSync(path)) continue;
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, template(key));
		created = true;
	}
	report({
		step: "brain section",
		status: created ? "done" : "already done",
		note: section,
	});

	report({ step: "brain index", status: addPointer(dir, key, section) });

	const paths = ["CLAUDE.md", ...files];
	if (await hasChanges(dir, paths)) {
		await git(dir, "add", "--", ...paths);
		await git(dir, "commit", "-m", `brain: add project ${key}`, "--", ...paths);
		report({ step: "brain commit", status: "done" });
	} else report({ step: "brain commit", status: "already done" });

	report(await push(dir));
}

/** Appends `- [key](section/CLAUDE.md)` to the brain's top CLAUDE.md once. */
export function addPointer(dir: string, key: string, section: string): Status {
	const index = join(dir, "CLAUDE.md");
	const target = `(${section}/CLAUDE.md)`;
	const text = existsSync(index) ? readFileSync(index, "utf8") : "";
	if (text.includes(target)) return "already done";
	const sep = text === "" || text.endsWith("\n") ? "" : "\n";
	appendFileSync(index, `${sep}- [${key}]${target}\n`);
	return "done";
}

/** A failed push is reported, not thrown, so every local step still runs first. */
async function push(dir: string): Promise<Step> {
	const step = "brain push";
	if (!(await hasRemote(dir))) {
		return { step, status: "skipped", note: "no git remote" };
	}
	if ((await aheadOfUpstream(dir)) === 0)
		return { step, status: "already done" };
	try {
		await git(dir, "push");
		return { step, status: "done" };
	} catch (err) {
		if (!(err instanceof FailedError)) throw err;
		return { step, status: "failed", note: err.message };
	}
}
