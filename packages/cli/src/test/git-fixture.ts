import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Git isolated from the user's config (no signing, hooks or aliases) with a
 * fixed identity; pass it to both the test's git calls and the `uruk` runs.
 */
export function gitEnv(dir: string): NodeJS.ProcessEnv {
	const config = join(dir, "gitconfig");
	writeFileSync(config, "[init]\n\tdefaultBranch = main\n");
	return {
		GIT_CONFIG_GLOBAL: config,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.invalid",
		GIT_COMMITTER_NAME: "Test",
		GIT_COMMITTER_EMAIL: "test@example.invalid",
	};
}

export function gitIn(env: NodeJS.ProcessEnv) {
	return (cwd: string, ...args: string[]): string =>
		execFileSync("git", args, {
			cwd,
			env: { ...process.env, ...env },
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
}

export function write(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

/** A bare repo at `<dir>/remote.git` seeded with `files`; returns its path. */
export function bareRemote(
	dir: string,
	env: NodeJS.ProcessEnv,
	files: Record<string, string>,
): string {
	const git = gitIn(env);
	const remote = join(dir, "remote.git");
	const seed = join(dir, "seed");
	git(dir, "init", "--bare", remote);
	git(dir, "init", seed);
	for (const [rel, text] of Object.entries(files)) write(join(seed, rel), text);
	git(seed, "add", ".");
	git(seed, "commit", "-m", "seed");
	git(seed, "push", remote, "HEAD:main");
	return remote;
}
