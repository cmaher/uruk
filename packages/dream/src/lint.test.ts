import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Config } from "./config.js";
import { Layout } from "./layout.js";
import { type IndexedFile, lint } from "./lint.js";
import { gitRun, SAMPLE, tempDir, write } from "./testing.js";

const names = (v: IndexedFile[]) => v.map((f) => f.file);

function run(b: string) {
	return lint(b, Config.load(b), Layout.load(b));
}

describe("lint", () => {
	it("finds each problem kind", () => {
		const b = tempDir();
		write(b, "DREAM.md", SAMPLE);
		write(b, "CLAUDE.md", "- [Reference](reference/CLAUDE.md)\n");
		const long = `- [Indexed](indexed.md) — ${"word ".repeat(30)}\n`;
		write(b, "reference/CLAUDE.md", `${long}- [Gone](gone.md) — x\n`);
		write(
			b,
			"reference/indexed.md",
			"links [unindexed](unindexed.md), see `pkg/a/b.go:33` and x.rs:1-9\n" +
				"```\nfenced.go:1\n```\nversion 1.2:3 and https://e.example/p.go:4x\n" +
				"then `:84`, (:464-505) and (WWM:455-457), not 10:30 or (10:30)",
		);
		write(b, "reference/unindexed.md", "x");
		write(b, "reference/orphan.md", "x");
		write(b, "reference/generated/dump.md", "x");
		write(b, "working/CLAUDE.md", "- [Stream](stream/README.md) — s\n");
		write(b, "working/stream/README.md", "[d](design.md)");
		write(b, "working/stream/design.md", "scratch.go:12");
		write(b, "extra/note.md", "x");
		mkdirSync(join(b, "reference/empty"));

		const r = run(b);
		expect(r.broken_links).toHaveLength(1);
		expect(r.broken_links[0]?.resolved).toBe("reference/gone.md");
		expect(names(r.missing_from_index)).toEqual([
			"reference/orphan.md",
			"reference/unindexed.md",
		]);
		expect(names(r.orphans)).toEqual(["reference/orphan.md"]);
		expect(r.long_index_entries).toHaveLength(1);
		expect(r.empty_folders).toEqual(["reference/empty"]);
		expect(r.unlisted_folders).toEqual(["extra"]);
		expect(r.line_refs).toHaveLength(1);
		const lr = r.line_refs[0];
		expect(lr?.file).toBe("reference/indexed.md");
		expect(lr?.examples.map((e) => e.ref)).toEqual([
			"pkg/a/b.go:33",
			"x.rs:1-9",
			"`:84`",
			"(:464-505)",
			"(WWM:455-457)",
		]);
		expect(lr?.count).toBe(5);
	});

	it("applies folder roles to each section of a sectioned brain", () => {
		const b = tempDir();
		write(b, "DREAM.md", SAMPLE);
		write(
			b,
			"CLAUDE.md",
			"- [Shared](shared/CLAUDE.md)\n- [hyp](projects/hyp/CLAUDE.md)\n",
		);
		write(b, "shared/CLAUDE.md", "- [Reference](reference/CLAUDE.md)\n");
		write(b, "shared/reference/CLAUDE.md", "- [A](a.md)\n");
		write(b, "shared/reference/a.md", "see x.rs:3");
		write(b, "shared/reference/generated/dump.md", "x.rs:9");
		write(b, "projects/hyp/CLAUDE.md", "- [Reference](reference/CLAUDE.md)\n");
		write(b, "projects/hyp/reference/CLAUDE.md", "- [B](b.md)\n");
		write(
			b,
			"projects/hyp/reference/b.md",
			"y.go:1 and [s](../../../shared/reference/a.md)",
		);
		write(b, "projects/hyp/reference/unindexed.md", "x");
		write(b, "projects/hyp/scratchpad/n.md", "x");
		write(b, "projects/other/working/s.md", "x");
		write(b, "misc/n.md", "x");
		write(b, "projects/README.md", "x");

		expect(Layout.load(b).sections).toEqual([
			"shared",
			"projects/hyp",
			"projects/other",
		]);
		const r = run(b);
		expect(r.broken_links).toEqual([]);
		expect(r.line_refs.map((l) => l.file)).toEqual([
			"projects/hyp/reference/b.md",
			"shared/reference/a.md",
		]);
		expect(names(r.missing_from_index)).toEqual([
			"projects/hyp/reference/unindexed.md",
			"projects/hyp/scratchpad/n.md",
		]);
		expect(r.unlisted_folders).toEqual(["misc", "projects/hyp/scratchpad"]);
	});

	it("line refs follow Rust's Unicode word characters", () => {
		const b = tempDir();
		write(b, "DREAM.md", SAMPLE);
		write(b, "reference/CLAUDE.md", "- [N](n.md)\n");
		write(b, "reference/n.md", "see ünï/fïle.ts:12 and é.ts:3\n");
		expect(run(b).line_refs[0]?.examples.map((e) => e.ref)).toEqual([
			"ünï/fïle.ts:12",
			"é.ts:3",
		]);
	});

	it("a sparse checkout lints only the sections present", () => {
		const b = tempDir();
		gitRun(b, ["init", "-q"]);
		write(b, "DREAM.md", SAMPLE);
		write(b, "shared/reference/a.md", "x");
		write(b, "projects/other/x.md", "x");
		write(b, "projects/hyp/reference/CLAUDE.md", "- [B](b.md)\n");
		write(
			b,
			"projects/hyp/reference/b.md",
			"[shared](../../../shared/reference/a.md) [other](../../other/x.md) " +
				"[dir](../../other/) [gone](gone.md)",
		);
		gitRun(b, ["add", "-A"]);
		gitRun(b, ["commit", "-q", "-m", "init"]);
		gitRun(b, ["sparse-checkout", "set", "projects/hyp"]);
		expect(Layout.load(b).sections).toEqual(["projects/hyp"]);
		const r = run(b);
		// Links outside the sparse set are not judged; a missing file inside it is broken.
		expect(r.broken_links.map((l) => l.resolved)).toEqual([
			"projects/hyp/reference/gone.md",
		]);
		expect(r.unlisted_folders).toEqual([]);
	});

	it("in a full checkout, links to a missing section are broken", () => {
		const b = tempDir();
		gitRun(b, ["init", "-q"]);
		write(b, "DREAM.md", SAMPLE);
		write(b, "projects/hyp/reference/CLAUDE.md", "- [B](b.md)\n");
		write(
			b,
			"projects/hyp/reference/b.md",
			"[shared](../../../shared/reference/a.md) [dir](../../other/)",
		);
		gitRun(b, ["add", "-A"]);
		gitRun(b, ["commit", "-q", "-m", "init"]);
		expect(run(b).broken_links.map((l) => l.resolved)).toEqual([
			"shared/reference/a.md",
			"projects/other",
		]);
	});
});
