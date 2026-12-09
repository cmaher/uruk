import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	latestAt,
	loadState,
	normalizeKeys,
	parseState,
	type ReviewEntry,
	saveState,
	serializeState,
	sessionKey,
	statePath,
} from "./state.js";
import { tempDir, write } from "./testing.js";

const HOME = "/Users/example";
const key = (path: string) => sessionKey(path, HOME);
const cursor = (lines: number, harvested_at: string) => ({
	lines,
	harvested_at,
});

describe("state", () => {
	it("session keys drop the home directory", () => {
		expect(
			key("/Users/example/.claude/projects/-Users-example-src-app/s1.jsonl"),
		).toBe("~/.claude/projects/~-src-app/s1.jsonl");
		expect(key("/Users/example/.claude/projects/-Users-example/s1.jsonl")).toBe(
			"~/.claude/projects/~/s1.jsonl",
		);
		expect(
			key("/Users/example/.claude/projects/-Users-example--ur-pool-1/s.jsonl"),
		).toBe("~/.claude/projects/~--ur-pool-1/s.jsonl");
		expect(key("/Users/example")).toBe("~");
		expect(key("/opt/t/s.jsonl")).toBe("/opt/t/s.jsonl");
		expect(key("/opt/t/-Users-example-x/s.jsonl")).toBe("/opt/t/~-x/s.jsonl");
		expect(key("/Users/examples/a")).toBe("/Users/examples/a");
		expect(key("/t/-Users-examples-x/s.jsonl")).toBe(
			"/t/-Users-examples-x/s.jsonl",
		);
		const done = "~/.claude/projects/~-src-app/s1.jsonl";
		expect(key(done)).toBe(done);
		expect(sessionKey("/Users/example/a", null)).toBe("/Users/example/a");
		expect(sessionKey("/Users/example/a", "/Users/example/")).toBe("~/a");
	});

	it("the same session file in two directories keeps two keys", () => {
		const a = key(
			"/Users/example/.claude/projects/-Users-example-src-a/s.jsonl",
		);
		const b = key(
			"/Users/example/.claude/projects/-Users-example-src-b/s.jsonl",
		);
		expect(a).not.toBe(b);
		const got = normalizeKeys(
			{
				"/Users/example/.claude/projects/-Users-example-src-a/s.jsonl": cursor(
					3,
					"2026-01-01",
				),
				[b]: cursor(5, "2026-01-02"),
			},
			HOME,
		);
		expect(Object.keys(got)).toHaveLength(2);
		expect(got[a]?.lines).toBe(3);
		expect(got[b]?.lines).toBe(5);
	});

	it("an old absolute key merges with its new form; the cursor that read further wins", () => {
		const old =
			"/Users/example/.claude/projects/-Users-example-src-app/s1.jsonl";
		const fresh = key(old);
		const got = normalizeKeys(
			{
				[old]: cursor(7, "2026-01-02"),
				[fresh]: cursor(4, "2026-01-01"),
				"/opt/t/s.jsonl": cursor(1, "2026-01-01"),
			},
			HOME,
		);
		expect(Object.keys(got).sort()).toEqual(["/opt/t/s.jsonl", fresh]);
		expect(got[fresh]?.lines).toBe(7);
	});

	it("load rewrites absolute keys, keeps unknown keys, and save persists them", () => {
		const brain = tempDir();
		const old = `${HOME}/.claude/projects/-Users-example-src-example/s1.jsonl`;
		write(
			brain,
			".dream/state.json",
			JSON.stringify({
				harvest: { sessions: { [old]: { lines: 2, harvested_at: "T" } } },
				future: 1,
			}),
		);
		const st = loadState(brain, HOME);
		const fresh = "~/.claude/projects/~-src-example/s1.jsonl";
		expect(Object.keys(st.harvest.sessions)).toEqual([fresh]);
		saveState(brain, st);
		const saved = readFileSync(statePath(brain), "utf8");
		expect(saved).not.toContain(HOME);
		expect(saved).toContain(fresh);
		expect(saved).toContain('"future": 1');
		expect(saved.endsWith("}\n")).toBe(true);
	});

	it("re-emits unknown nested objects with sorted keys, as serde_json does", () => {
		const st = parseState(
			'{"zz": {"b": 1, "a": [{"y": 1, "x": 2}]}, "refs": {}}',
			"state.json",
			HOME,
		);
		expect(serializeState(st)).toContain(
			'"zz": {\n    "a": [\n      {\n        "x": 2,\n        "y": 1\n      }\n    ],\n    "b": 1\n  }',
		);
	});

	it("an absent file is the empty state; a malformed one is an error", () => {
		const brain = tempDir();
		expect(serializeState(loadState(brain, HOME))).toBe(
			'{\n  "refs": {},\n  "reviews": {}\n}\n',
		);
		write(brain, ".dream/state.json", "{not json");
		expect(() => loadState(brain, HOME)).toThrow(statePath(brain));
		write(brain, ".dream/state.json", '{"refs": {"t:1": {"state": 3}}}');
		expect(() => loadState(brain, HOME)).toThrow("refs.t:1.state");
	});

	it("old state without `at` loads, and latestAt prefers the newest review", () => {
		const old = `{"reviews": {"r/a.md": {"last_reviewed": "2026-01-02", "interval_days": 30,
			"history": [{"date": "2026-01-01", "outcome": "unchanged"}]}}}`;
		const st = parseState(old, "state.json", HOME);
		const rec = st.reviews["r/a.md"];
		expect(rec?.history[0]?.at).toEqual({});
		expect(rec && latestAt(rec).size).toBe(0);
		expect(serializeState(st)).not.toContain('"at"');
		expect(serializeState(st)).not.toContain('"note"');

		const entry = (date: string, at: Record<string, string>): ReviewEntry => ({
			date,
			outcome: "unchanged",
			note: null,
			at,
		});
		const got = latestAt({
			last_reviewed: "2026-03-01",
			interval_days: 30,
			history: [
				entry("2026-01-01", { x: "old", y: "y1" }),
				entry("2026-02-01", { x: "new" }),
				entry("2026-03-01", {}),
			],
		});
		expect(got.get("x")).toEqual(["new", "2026-02-01"]);
		expect(got.get("y")).toEqual(["y1", "2026-01-01"]);
	});
});
