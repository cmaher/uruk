import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitEnv as cleanEnv } from "@uruk/dream";
import { expect } from "vitest";
import type { E2e } from "./harness.js";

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
			env: { ...cleanEnv(), ...env },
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

/**
 * An e2e test's git setup: isolated git env (plus `extraEnv`), `run`/`json` that pass it to
 * `uruk`, and `git` for the test's own calls.
 */
export function gitE2e(t: E2e, extraEnv: NodeJS.ProcessEnv = {}) {
	const env = { ...gitEnv(t.dir), ...extraEnv };
	const run = (args: string[]) => t.run(args, { env });
	const json = async <T>(args: string[]): Promise<T> => {
		const res = await run(["--output", "json", ...args]);
		expect(res.stderr, `uruk ${args.join(" ")}`).toBe("");
		expect(res.code).toBe(0);
		return (JSON.parse(res.stdout) as { data: T }).data;
	};
	return { dir: t.dir, env, run, json, git: gitIn(env) };
}
