import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { FailedError, UsageError } from "./errors.js";

/**
 * Runs a program with an argument array (never a shell). A non-zero exit is a
 * `FailedError` carrying the program's stderr.
 */
export function exec(
	program: string,
	args: readonly string[],
	cwd: string,
): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(
			program,
			args,
			{ cwd, maxBuffer: 64 * 1024 * 1024 },
			(err, stdout, stderr) => {
				if (!err) return resolve(stdout);
				const detail = (stderr || stdout || err.message).trim();
				reject(
					new FailedError(`${program} ${args[0] ?? ""} failed: ${detail}`),
				);
			},
		);
	});
}

export const git = (cwd: string, ...args: string[]) => exec("git", args, cwd);

/** `git` that reports a non-zero exit as `null` instead of throwing. */
async function gitMaybe(
	cwd: string,
	...args: string[]
): Promise<string | null> {
	try {
		return await git(cwd, ...args);
	} catch (err) {
		if (err instanceof FailedError) return null;
		throw err;
	}
}

const lines = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l !== "");

export async function isRepo(dir: string): Promise<boolean> {
	return (await gitMaybe(dir, "rev-parse", "--is-inside-work-tree")) !== null;
}

export async function hasRemote(dir: string, name?: string): Promise<boolean> {
	const remotes = lines(await git(dir, "remote"));
	return name === undefined ? remotes.length > 0 : remotes.includes(name);
}

export async function hasCommit(dir: string): Promise<boolean> {
	return (await gitMaybe(dir, "rev-parse", "--verify", "-q", "HEAD")) !== null;
}

/** Clones `remote` into `path` (must be absent or empty); sparse in cone mode when sections are given. */
export async function clone(
	remote: string,
	path: string,
	sections: readonly string[] | undefined,
): Promise<void> {
	if (existsSync(path) && readdirSync(path).length > 0) {
		throw new UsageError(`${path} exists and is not empty`);
	}
	if (sections === undefined) {
		await git(process.cwd(), "clone", "--", remote, path);
		return;
	}
	await git(
		process.cwd(),
		"clone",
		"--filter=blob:none",
		"--sparse",
		"--",
		remote,
		path,
	);
	await setSections(path, sections);
}

/** The sparse-checkout cone set, or `null` when the checkout has everything. */
export async function sections(dir: string): Promise<string[] | null> {
	const sparse = await gitMaybe(dir, "config", "--bool", "core.sparseCheckout");
	if (sparse?.trim() !== "true") return null;
	return lines(await git(dir, "sparse-checkout", "list"));
}

export async function setSections(
	dir: string,
	set: readonly string[],
): Promise<void> {
	await git(dir, "sparse-checkout", "set", "--cone", "--", ...set);
}

/** Whether `section` is checked out by the cone set (itself or an ancestor is in it). */
export function covers(set: readonly string[], section: string): boolean {
	return set.some((s) => s === section || section.startsWith(`${s}/`));
}

/** Directories directly under `parent` ("" for the top) at HEAD. */
async function subdirs(dir: string, parent: string): Promise<string[]> {
	const args = ["ls-tree", "-d", "--name-only", "HEAD"];
	if (parent !== "") args.push("--", `${parent}/`);
	return lines(await git(dir, ...args));
}

/** Whether `section` is a directory at HEAD. */
export async function isSection(
	dir: string,
	section: string,
): Promise<boolean> {
	const type = await gitMaybe(dir, "cat-file", "-t", `HEAD:${section}`);
	return type?.trim() === "tree";
}

/** Whether `parent` has files of its own (not in subdirectories) at HEAD. */
async function hasOwnFiles(dir: string, parent: string): Promise<boolean> {
	const entries = lines(await git(dir, "ls-tree", "HEAD", "--", `${parent}/`));
	return entries.some((e) => !e.split(/\s+/, 3)[1]?.startsWith("tree"));
}

/**
 * The set without `section`. An ancestor in the set is replaced by its
 * subdirectories down to the section's parent, so its siblings stay. Cone mode
 * keeps a directory's own files only while one of its subdirectories is in
 * the set, so removing the only subdirectory of a directory with files refuses.
 */
export async function withoutSection(
	dir: string,
	set: readonly string[],
	section: string,
): Promise<string[]> {
	if (set.includes(section)) return set.filter((s) => s !== section);
	const ancestor = set.find((s) => section.startsWith(`${s}/`));
	if (ancestor === undefined) {
		throw new UsageError(`${section} is not in the sparse-checkout set`);
	}
	let next = set.filter((s) => s !== ancestor);
	let parent = ancestor;
	for (const part of section.slice(ancestor.length + 1).split("/")) {
		const children = await subdirs(dir, parent);
		const child = parent === "" ? part : `${parent}/${part}`;
		const siblings = children.filter((c) => c !== child);
		if (siblings.length === 0 && (await hasOwnFiles(dir, parent))) {
			throw new UsageError(
				`cannot remove ${section}: it is the only subdirectory of ${parent}, and cone mode cannot keep ${parent}'s own files without it; remove ${parent} instead`,
			);
		}
		next = [...next, ...siblings];
		parent = child;
	}
	return next;
}

/** Every top-level directory at HEAD: the cone set equal to a full checkout. */
export const allSections = (dir: string) => subdirs(dir, "");

/**
 * `pull --rebase --autostash` then `push`. A rebase conflict stops with the
 * conflicted files listed and the repo left mid-rebase for the user.
 */
export async function sync(dir: string): Promise<void> {
	try {
		await git(dir, "pull", "--rebase", "--autostash");
	} catch (err) {
		const conflicted = lines(
			(await gitMaybe(dir, "diff", "--name-only", "--diff-filter=U")) ?? "",
		);
		if (conflicted.length === 0) throw err;
		throw new FailedError(
			`rebase conflict in ${dir}; resolve it and run \`git rebase --continue\` (or \`git rebase --abort\`). Conflicted files:\n${conflicted.map((f) => `  ${f}`).join("\n")}`,
		);
	}
	await git(dir, "push");
}

/** Commits ahead of the upstream; `null` when the branch has no upstream. */
export async function aheadOfUpstream(dir: string): Promise<number | null> {
	const count = await gitMaybe(dir, "rev-list", "--count", "@{u}..HEAD");
	return count === null ? null : Number(count.trim());
}

/** Whether any of `paths` differs from HEAD (staged, unstaged or untracked). */
export async function hasChanges(
	dir: string,
	paths: readonly string[],
): Promise<boolean> {
	const status = await git(
		dir,
		"status",
		"--porcelain",
		"--untracked-files=all",
		"--",
		...paths,
	);
	return status.trim() !== "";
}

/** Whether `path` differs from HEAD (staged, unstaged or untracked). */
export async function isDirty(dir: string, path: string): Promise<boolean> {
	return hasChanges(dir, [path]);
}
