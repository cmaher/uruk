import { describe, expect, test } from "vitest";
import type { DreamOutcome } from "./model.js";
import { errorCode, testManagers } from "./testing.js";

function setup() {
	const m = testManagers();
	m.brains.add({ name: "main", path: "/tmp/uruk-dream-runs-main" });
	return m;
}

describe("DreamRunManager", () => {
	test("start, list and finish the newest open run", () => {
		const m = setup();
		const first = m.dreamRuns.start("main", "block:1");
		const second = m.dreamRuns.start("main", "block:2");
		expect(second).toMatchObject({
			brain: "main",
			rex_block: "block:2",
			finished_at: null,
			outcome: null,
		});
		const done = m.dreamRuns.finish("main", "ok");
		expect(done.id).toBe(second.id);
		expect(done.outcome).toBe("ok");
		expect(done.finished_at).not.toBeNull();
		expect(m.dreamRuns.finish("main", "abandoned").id).toBe(first.id);
		expect(errorCode(() => m.dreamRuns.finish("main", "ok"))).toBe("not_found");
		expect(m.dreamRuns.list("main").runs.map((r) => r.rex_block)).toEqual([
			"block:2",
			"block:1",
		]);
	});

	test("new_links counts links indexed after the newest run started", () => {
		const m = setup();
		const insert = (to: string, at: string) =>
			m.db
				.prepare(
					"INSERT INTO brain_link (brain_id, from_path, to_path, kind, evidence, created_at) VALUES (1, 'shared/a.md', ?, 'markdown', 'x', ?)",
				)
				.run(to, at);
		insert("projects/a/x.md", "2026-01-01T00:00:00.000Z");
		expect(m.dreamRuns.list("main").new_links).toBe(1);
		m.dreamRuns.start("main", "block:1");
		expect(m.dreamRuns.list("main").new_links).toBe(0);
		insert("projects/a/y.md", "2999-01-01T00:00:00.000Z");
		expect(m.dreamRuns.list("main").new_links).toBe(1);
	});

	test("rejects a bad outcome, an empty block and an unknown brain", () => {
		const m = setup();
		m.dreamRuns.start("main", "block:1");
		expect(
			errorCode(() => m.dreamRuns.finish("main", "meh" as DreamOutcome)),
		).toBe("invalid_argument");
		expect(errorCode(() => m.dreamRuns.start("main", " "))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => m.dreamRuns.start("nope", "b"))).toBe("not_found");
	});
});
