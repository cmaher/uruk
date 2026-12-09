import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { git } from "./files.js";
import { porcelainPaths, status } from "./status.js";
import { tempDir, write } from "./testing.js";

function run(dir: string, args: string[]): void {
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
		{ cwd: dir, encoding: "utf8" },
	);
	expect(out.status, out.stderr).toBe(0);
}

const REPORT =
	"# Dream report 2026-01-15\nSummary: 1 findings, 1 changes.\n" +
	"## Needs a human\n- reference/a.md: no source\n- decide x\n";

describe("status", () => {
	it("no reports and no commits is not an error", () => {
		const b = tempDir();
		run(b, ["init", "-q"]);
		write(b, "notes.md", "x");
		const s = status(b);
		expect(s.report).toBeNull();
		expect(s.uncommitted).toEqual({ dream: [], other: ["notes.md"] });
	});

	it("an interrupted, then committed, run", () => {
		const b = tempDir();
		run(b, ["init", "-q"]);
		write(b, "a.md", "a");
		run(b, ["add", "."]);
		run(b, ["commit", "-qm", "brain: init"]);

		write(b, ".dream/reports/2026-01-15.md", REPORT);
		write(b, ".dream/state.json", "{}");
		write(b, "a.md", "b");
		let s = status(b);
		expect(s.report?.path).toBe(".dream/reports/2026-01-15.md");
		expect(s.report?.run_commit).toBeNull();
		expect(s.report?.needs_human).toEqual([
			"reference/a.md: no source",
			"decide x",
		]);
		expect(s.uncommitted).toEqual({
			dream: [".dream/reports/2026-01-15.md", ".dream/state.json"],
			other: ["a.md"],
		});

		// A subject that only contains the run subject does not count.
		run(b, ["add", "."]);
		run(b, ["commit", "-qm", "revert brain:dream: 2026-01-15"]);
		expect(status(b).report?.run_commit).toBeNull();
		run(b, ["commit", "-q", "--allow-empty", "-m", "brain:dream: 2026-01-15"]);
		s = status(b);
		expect(s.report?.run_commit).toBe(git(b, ["rev-parse", "HEAD"]));
		expect(s.uncommitted).toEqual({ dream: [], other: [] });

		// A second run the same day, interrupted: the earlier commit doesn't count, and only the
		// new block's items are reported.
		write(
			b,
			".dream/reports/2026-01-15.md",
			`${REPORT}\n# Dream report 2026-01-15 (run 2)\n## Needs a human\n- later\n`,
		);
		const r = status(b).report;
		expect(r?.run_commit).toBeNull();
		expect(r?.needs_human).toEqual(["later"]);
	});

	it("outside a git repository is an error", () => {
		expect(() => status(tempDir())).toThrow("git status");
	});

	it("porcelain reports both sides of a rename", () => {
		expect(
			porcelainPaths("R  new.md\0old.md\0 M .dream/state.json\0?? x y.md\0"),
		).toEqual(["new.md", "old.md", ".dream/state.json", "x y.md"]);
	});
});
