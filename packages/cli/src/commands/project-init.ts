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
	hasCommit,
	hasRemote,
	isDirty,
	isRepo,
	sections,
	setSections,
} from "../brain-git.js";
import type { Ctx } from "../context.js";
import { FailedError, ServerError, UsageError } from "../errors.js";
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
			const pushError = await init(ctx, key, opts, report);
			if (ctx.format() === "json") emitLocal("json", steps, () => "");
			if (pushError !== null) throw new FailedError(pushError);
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
): Promise<string | null> {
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
	if (picked === null) return null;
	const section = picked.project.brain_section ?? `projects/${key}`;
	return scaffold(picked.brain, key, section, report);
}

async function github(root: string): Promise<Step> {
	const step = "github repo";
	if (await hasRemote(root, "origin")) return { step, status: "already done" };
	const args = ["repo", "create", "--private", "--source", root];
	// gh cannot push a repo without commits.
	if (await hasCommit(root)) args.push("--push");
	// `--` so a root named like `-x` is never read as a flag.
	args.push("--", basename(root));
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

/**
 * Sparse set, section files, top index pointer, commit and push. Commits only
 * what this run wrote; returns the push error, if any.
 */
async function scaffold(
	brain: Brain,
	key: string,
	section: string,
	report: (s: Step) => void,
): Promise<string | null> {
	const dir = brain.path;
	const set = await sections(dir);
	if (set === null || covers(set, section)) {
		report({ step: "sparse set", status: "already done" });
	} else {
		await setSections(dir, [...set, section]);
		report({ step: "sparse set", status: "done" });
	}

	const index = join(dir, "CLAUDE.md");
	const needsPointer = !hasPointer(index, section);
	if (needsPointer && (await isDirty(dir, "CLAUDE.md"))) {
		throw new UsageError(
			`${index} has uncommitted changes; commit or revert them, then re-run`,
		);
	}

	const written: string[] = [];
	for (const [name, template] of Object.entries(TEMPLATES)) {
		const rel = `${section}/${name}`;
		const path = join(dir, rel);
		if (existsSync(path)) continue;
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, template(key));
		written.push(rel);
	}
	report({
		step: "brain section",
		status: written.length > 0 ? "done" : "already done",
		note: section,
	});

	report({ step: "brain index", status: addPointer(dir, key, section) });
	if (needsPointer) written.push("CLAUDE.md");

	if (written.length > 0) {
		await git(dir, "add", "--", ...written);
		await git(
			dir,
			"commit",
			"-m",
			`brain: add project ${key}`,
			"--",
			...written,
		);
		report({ step: "brain commit", status: "done" });
	} else report({ step: "brain commit", status: "already done" });

	return push(dir, brain.name, report);
}

function hasPointer(index: string, section: string): boolean {
	return (
		existsSync(index) &&
		readFileSync(index, "utf8").includes(`(${section}/CLAUDE.md)`)
	);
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

/**
 * A failed push is reported, not thrown, so every local step still runs
 * first; returns git's error for the caller to print once.
 */
async function push(
	dir: string,
	name: string,
	report: (s: Step) => void,
): Promise<string | null> {
	const step = "brain push";
	if (!(await hasRemote(dir))) {
		report({ step, status: "skipped", note: "no git remote" });
	} else if ((await aheadOfUpstream(dir)) === 0) {
		report({ step, status: "already done" });
	} else {
		try {
			await git(dir, "push");
			report({ step, status: "done" });
		} catch (err) {
			if (!(err instanceof FailedError)) throw err;
			report({
				step,
				status: "failed",
				note: `retry with \`uruk brain sync ${name}\``,
			});
			return err.message;
		}
	}
	return null;
}
