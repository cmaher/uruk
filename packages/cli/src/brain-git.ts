import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { gitEnv } from "@uruk/dream";
import { exec } from "./bin.js";
import { FailedError, UsageError } from "./errors.js";

export const git = (cwd: string, ...args: string[]) =>
	exec("git", args, { cwd, env: gitEnv() });

/** `git` that reports a non-zero exit as `null` instead of throwing. */
export async function gitMaybe(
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

/** Paths that differ from HEAD (staged, unstaged or untracked), relative to the repo's top. */
export async function changedPaths(dir: string): Promise<string[]> {
	const status = await git(
		dir,
		"status",
		"--porcelain",
		"-z",
		"--no-renames",
		"--untracked-files=all",
	);
	return status
		.split("\0")
		.filter((entry) => entry !== "")
		.map((entry) => entry.slice(3));
}

/** When the newest of `paths` was written (ms); 0 when all of them are deletions. */
export function lastWritten(dir: string, paths: readonly string[]): number {
	return Math.max(
		0,
		...paths.map(
			(p) => statSync(join(dir, p), { throwIfNoEntry: false })?.mtimeMs ?? 0,
		),
	);
}

/** Throws while a rebase, merge or unresolved conflict is open: committing then would record it. */
export async function assertSettled(dir: string): Promise<void> {
	for (const name of ["rebase-merge", "rebase-apply", "MERGE_HEAD"]) {
		const path = await git(dir, "rev-parse", "--git-path", name);
		if (existsSync(resolve(dir, path.trim()))) {
			throw new FailedError(
				`${dir} is in the middle of a rebase or merge; finish or abort it, then sync again`,
			);
		}
	}
	const unmerged = await conflictedFiles(dir);
	if (unmerged.length > 0) {
		throw new FailedError(
			`${dir} has unresolved conflicts:\n${indented(unmerged)}`,
		);
	}
}

/** Commits every change in the repo, naming the files in the message. */
export async function commitAll(
	dir: string,
	paths: readonly string[],
): Promise<void> {
	await git(dir, "add", "--all");
	const what = paths.length === 1 ? "1 file" : `${paths.length} files`;
	await git(dir, "commit", "-m", `brain: sync ${what}`, "-m", paths.join("\n"));
}

const conflictedFiles = async (dir: string) =>
	lines(await git(dir, "diff", "--name-only", "--diff-filter=U"));

const indented = (files: readonly string[]) =>
	files.map((f) => `  ${f}`).join("\n");

/**
 * `pull --rebase --autostash` then `push`. A rebase conflict stops with the
 * conflicted files listed and the repo left mid-rebase for the user, or, with
 * `abortOnConflict` (nobody is watching), put back as it was before the pull.
 */
export async function sync(
	dir: string,
	opts: { abortOnConflict?: boolean } = {},
): Promise<void> {
	try {
		await git(dir, "pull", "--rebase", "--autostash");
	} catch (err) {
		const conflicted = await conflictedFiles(dir);
		if (conflicted.length === 0) throw err;
		if (opts.abortOnConflict) {
			await git(dir, "rebase", "--abort");
			throw new FailedError(
				`${dir} conflicts with its remote; nothing was pulled or pushed. Run \`uruk brain sync\` to resolve it. Conflicted files:\n${indented(conflicted)}`,
			);
		}
		throw new FailedError(
			`rebase conflict in ${dir}; resolve it and run \`git rebase --continue\` (or \`git rebase --abort\`). Conflicted files:\n${indented(conflicted)}`,
		);
	}
	await git(dir, "push");
}

/** Commits ahead of the upstream; `null` when the branch has no upstream. */
export async function aheadOfUpstream(dir: string): Promise<number | null> {
	const count = await gitMaybe(dir, "rev-list", "--count", "@{u}..HEAD");
	return count === null ? null : Number(count.trim());
}

/** Whether `path` differs from HEAD (staged, unstaged or untracked). */
export async function isDirty(dir: string, path: string): Promise<boolean> {
	const status = await git(
		dir,
		"status",
		"--porcelain",
		"--untracked-files=all",
		"--",
		path,
	);
	return status.trim() !== "";
}

/** Appends `- [key](target)` to the brain's top CLAUDE.md, on a line of its own. */
export function appendPointer(dir: string, key: string, target: string): void {
	const index = join(dir, "CLAUDE.md");
	const text = existsSync(index) ? readFileSync(index, "utf8") : "";
	const sep = text === "" || text.endsWith("\n") ? "" : "\n";
	appendFileSync(index, `${sep}- [${key}](${target})\n`);
}
