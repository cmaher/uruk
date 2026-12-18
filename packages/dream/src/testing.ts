/** Test helpers: the sample DREAM.md from ur's tests and a throwaway brain directory. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitEnv } from "./git-env.js";

export const SAMPLE = `# Dream config

Prose the scripts ignore.

\`\`\`toml
off_limits = ["reference/generated/**"]

[[folders]]
path = "reference"
role = "durable"

[[folders]]
path = "working"
role = "scratch"
promote_to = "reference"

[[ref_kinds]]
kind = "ticket"
id = "{key}"
patterns = ['\\b(?P<key>EXAMPLE-\\d+)\\b']
check = ["example-tracker", "show", "{key}"]
state = '^status: (\\w+)$'
done = ["closed"]
not_done = ["open", "in_progress"]

[[ref_kinds]]
kind = "pr"
id = "{repo}#{n}"
check = ["example-forge", "pr-state", "example-org/{repo}#{n}"]
done = ["MERGED"]
not_done = ["OPEN"]

[[ref_kinds.patterns]]
regex = '\\bexample-org/(?P<repo>[\\w-]+)#(?P<n>\\d+)'

[[ref_kinds.patterns]]
regex = '\\bPR #(?P<n>\\d+)'
set = { repo = "example-repo" }

[unclassified]
pattern = '\\b[A-Z][A-Z0-9]{1,9}-\\d+\\b'
ignore = ["ISO"]

[discovery]
allowed = true
max_calls = 20
\`\`\`
`;

/** A fresh temporary directory (not a git repository). */
export function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "dream-test-"));
}

/** Write `text` to `root/rel`, creating parent directories. */
export function write(root: string, rel: string, text: string): void {
	const p = join(root, rel);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, text);
}

/** Run git in `dir` with a fixed identity; trimmed stdout. Throws on failure. */
export function gitRun(dir: string, args: string[]): string {
	const out = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"-c",
			"commit.gpgsign=false",
			"-c",
			"core.hooksPath=/dev/null",
			...args,
		],
		{ cwd: dir, encoding: "utf8", env: gitEnv() },
	);
	if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
	return out.stdout.trim();
}

/** Commit `text` to `file` in the repo at `dir`; the new HEAD. */
export function commitFile(dir: string, file: string, text: string): string {
	write(dir, file, text);
	gitRun(dir, ["add", "-A"]);
	gitRun(dir, ["commit", "-q", "-m", file]);
	return gitRun(dir, ["rev-parse", "HEAD"]);
}

/**
 * A clone whose `origin/master` is a local ref (nothing is fetched), with one commit past it.
 * Returns the first commit.
 */
export function sourceRepo(dir: string): string {
	mkdirSync(dir, { recursive: true });
	gitRun(dir, ["init", "-q", "-b", "master"]);
	const first = commitFile(dir, "src/a.rs", "a");
	commitFile(dir, "src/b.rs", "b");
	commitFile(dir, "docs/c.md", "c");
	gitRun(dir, ["update-ref", "refs/remotes/origin/master", "HEAD"]);
	commitFile(dir, "src/unpushed.rs", "local only");
	return first;
}
