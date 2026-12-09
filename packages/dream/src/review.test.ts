import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveAt } from "./changes.js";
import { Config } from "./config.js";
import { Layout } from "./layout.js";
import { type Finding, recordAll, schedule } from "./review.js";
import { emptyState, type Outcome, type State } from "./state.js";
import { SAMPLE, sourceRepo, tempDir, write } from "./testing.js";

const NOW = new Date(2026, 5, 1, 12);
const finding = (outcome: Outcome): Finding => ({
	outcome,
	note: null,
	at: {},
});

function brain(): string {
	const b = tempDir();
	write(b, "DREAM.md", SAMPLE);
	write(b, "reference/CLAUDE.md", "- [a](a.md)");
	write(b, "reference/a.md", "never verified");
	write(b, "reference/b.md", "Last verified: 2000-01-01\n");
	write(b, "reference/generated/g.md", "x");
	return b;
}

function load(b: string) {
	return { cfg: Config.load(b), layout: Layout.load(b) };
}

describe("review", () => {
	it("orders by overdue and skips indexes and off-limits docs", () => {
		const b = brain();
		const { cfg, layout } = load(b);
		const r = schedule(b, cfg, layout, emptyState(), NOW);
		expect(r.docs.map((d) => d.file)).toEqual([
			"reference/b.md",
			"reference/a.md",
		]);
		expect(r.pick).toEqual(["reference/b.md"]);
	});

	it("intervals grow when unchanged and shrink when changed", () => {
		const b = brain();
		const { cfg, layout } = load(b);
		const st: State = emptyState();
		const f = "reference/a.md";
		const step = (o: Outcome) =>
			recordAll(b, cfg, layout, st, [f], finding(o), NOW)[f]?.interval_days;
		expect(step("unchanged")).toBe(30);
		expect(step("unchanged")).toBe(60);
		expect(step("unchanged")).toBe(120);
		expect(step("unchanged")).toBe(180);
		expect(step("changed")).toBe(90);
		expect(st.reviews[f]?.history).toHaveLength(5);
		const a = schedule(b, cfg, layout, st, NOW).docs.find((d) => d.file === f);
		expect([a?.reviews, a?.changed_reviews, a?.overdue_days]).toEqual([
			5, 1, -90,
		]);
		expect(() =>
			recordAll(
				b,
				cfg,
				layout,
				st,
				["reference/CLAUDE.md"],
				finding("changed"),
				NOW,
			),
		).toThrow("not a durable doc");
		expect(() =>
			recordAll(b, cfg, layout, st, ["../outside.md"], finding("changed"), NOW),
		).toThrow("not a durable doc");
	});

	it("history keeps the newest 20 reviews and min_days bounds halving", () => {
		const b = brain();
		const { cfg, layout } = load(b);
		const st = emptyState();
		for (let i = 0; i < 25; i += 1) {
			recordAll(
				b,
				cfg,
				layout,
				st,
				["reference/a.md"],
				finding("changed"),
				NOW,
			);
		}
		expect(st.reviews["reference/a.md"]?.history).toHaveLength(20);
		expect(st.reviews["reference/a.md"]?.interval_days).toBe(7);
	});

	it("reviewed --at is stored and review lists changes for picked docs", () => {
		const b = brain();
		const first = sourceRepo(join(b, "src-clone"));
		write(
			b,
			"DREAM.md",
			SAMPLE.replace(
				"[discovery]",
				'[[repos]]\nname = "src"\npath = "src-clone"\n\n[discovery]',
			),
		);
		write(
			b,
			"reference/b.md",
			"---\nsources:\n  - src: src\n---\nLast verified: 2000-01-01\n",
		);
		const { cfg, layout } = load(b);
		const st = emptyState();
		const at = resolveAt(b, cfg, [["src", first.slice(0, 10)]]);
		const f: Finding = { outcome: "unchanged", note: "n", at };
		const docs = ["reference/a.md", "reference/b.md"];
		expect(
			Object.keys(recordAll(b, cfg, layout, st, docs, f, NOW)),
		).toHaveLength(2);
		expect(st.reviews["reference/b.md"]?.history[0]?.at.src).toBe(first);
		const before = st.reviews["reference/a.md"]?.history.length;
		expect(() =>
			recordAll(
				b,
				cfg,
				layout,
				st,
				["reference/a.md", "reference/CLAUDE.md"],
				f,
				NOW,
			),
		).toThrow();
		expect(st.reviews["reference/a.md"]?.history.length).toBe(before);

		const rec = st.reviews["reference/b.md"];
		if (rec) rec.last_reviewed = "2000-01-01";
		const r = schedule(b, cfg, layout, st, NOW);
		expect(r.pick).toEqual(["reference/b.md"]);
		expect(r.changes_since["reference/b.md"]?.src).toMatchObject({
			commits: 1,
			since: first,
			paths: ["src/b.rs"],
		});
		expect(r.changes_since["reference/a.md"]).toBeUndefined();
	});

	it("a file named twice is recorded once", () => {
		const b = brain();
		const { cfg, layout } = load(b);
		const st = emptyState();
		const f = "reference/a.md";
		recordAll(b, cfg, layout, st, [f], finding("unchanged"), NOW);
		const out = recordAll(
			b,
			cfg,
			layout,
			st,
			[f, f],
			finding("unchanged"),
			NOW,
		);
		expect(Object.keys(out)).toHaveLength(1);
		expect(st.reviews[f]?.history).toHaveLength(2);
		expect(st.reviews[f]?.interval_days).toBe(60);
	});

	it("durable docs come from every section", () => {
		const b = tempDir();
		write(b, "DREAM.md", SAMPLE);
		write(b, "shared/reference/s.md", "x");
		write(b, "projects/hyp/reference/h.md", "x");
		write(b, "projects/hyp/reference/generated/g.md", "x");
		write(b, "projects/hyp/working/w.md", "x");
		const { cfg, layout } = load(b);
		const files = schedule(b, cfg, layout, emptyState(), NOW).docs.map(
			(d) => d.file,
		);
		expect(files.sort()).toEqual([
			"projects/hyp/reference/h.md",
			"shared/reference/s.md",
		]);
	});
});
