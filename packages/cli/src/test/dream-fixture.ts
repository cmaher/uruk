import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { gitEnv } from "@uruk/dream";
import { expect } from "vitest";
import { write as writeFile } from "./git-fixture.js";
import type { E2e } from "./harness.js";

export const DREAM_MD = `# Dream config

\`\`\`toml
[[folders]]
path = "reference"
role = "durable"

[[folders]]
path = "working"
role = "scratch"

[[ref_kinds]]
kind = "ticket"
patterns = ['\\bgs-\\d+\\b']
check = ["sh", "-c", "exit 7"]
done = ["closed"]

[discovery]
allowed = true
\`\`\`
`;

/** Writes `rel` under `root`, creating directories. */
export function write(root: string, rel: string, text: string): void {
	writeFile(join(root, rel), text);
}

/** A sectioned brain registered as `main`, and project gs (rooted at `gs/`) in it. */
export async function dreamSetup(t: E2e) {
	const brain = join(t.dir, "brain");
	write(brain, "DREAM.md", DREAM_MD);
	write(brain, "CLAUDE.md", "- [gs](projects/gs/CLAUDE.md)\n");
	write(brain, "projects/gs/CLAUDE.md", "- [Reference](reference/CLAUDE.md)\n");
	write(brain, "projects/gs/reference/CLAUDE.md", "- [A](a.md)\n");
	write(brain, "projects/gs/reference/a.md", "Last verified: 2000-01-01\n");
	write(brain, "projects/gs/working/s.md", "Work on gs-1, gs-2 and gs-99.\n");
	const git = spawnSync("git", ["init", "-q"], {
		cwd: brain,
		env: gitEnv(),
	});
	expect(git.status).toBe(0);
	mkdirSync(join(t.dir, "gs", "sub"), { recursive: true });
	await t.json(["brain", "add", "main", "--path", brain]);
	await t.json(["project", "add", "gs", "--root", "gs"]);
	await t.json(["project", "update", "gs", "--brain", "main"]);
	return { ...t, brain, cwd: join(t.dir, "gs", "sub") };
}
