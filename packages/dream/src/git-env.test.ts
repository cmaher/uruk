import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { git } from "./files.js";
import { GIT_LOCAL_ENV_VARS, gitEnv } from "./git-env.js";
import { commitFile, gitRun, tempDir } from "./testing.js";

describe("gitEnv", () => {
	const saved = { ...process.env };
	afterEach(() => {
		for (const name of GIT_LOCAL_ENV_VARS) delete process.env[name];
		Object.assign(process.env, saved);
	});

	it("lists exactly git's repository-local variables", () => {
		const out = spawnSync("git", ["rev-parse", "--local-env-vars"], {
			encoding: "utf8",
		});
		expect(out.status).toBe(0);
		const fromGit = out.stdout.split("\n").filter(Boolean);
		expect([...GIT_LOCAL_ENV_VARS].sort()).toEqual(fromGit.sort());
	});

	it("drops them and keeps everything else", () => {
		const env = gitEnv({ GIT_DIR: "/x", GIT_INDEX_FILE: "/y", PATH: "/p" });
		expect(env).toEqual({ PATH: "/p" });
	});

	it("keeps git calls in their own cwd when the caller exported GIT_DIR", () => {
		const decoy = realpathSync(tempDir());
		gitRun(decoy, ["init", "-q"]);
		const decoyHead = commitFile(decoy, "a.md", "a\n");
		const brain = realpathSync(tempDir());
		gitRun(brain, ["init", "-q"]);
		// What a hook run from a worktree of `decoy` would see.
		process.env.GIT_DIR = `${decoy}/.git`;
		process.env.GIT_WORK_TREE = decoy;
		process.env.GIT_INDEX_FILE = `${decoy}/.git/index`;

		expect(git(brain, ["rev-parse", "--show-toplevel"])).toBe(brain);
		commitFile(brain, "b.md", "b\n");
		gitRun(brain, ["init", "--bare", "-q", `${brain}/remote.git`]);

		const clean = { cwd: decoy, encoding: "utf8" as const, env: gitEnv() };
		const check = (args: string[]) =>
			spawnSync("git", args, clean).stdout.trim();
		expect(check(["rev-parse", "HEAD"])).toBe(decoyHead);
		expect(check(["config", "--bool", "core.bare"])).toBe("false");
	});
});
