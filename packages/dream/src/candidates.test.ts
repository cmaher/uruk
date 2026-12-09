import { describe, expect, it } from "vitest";
import { type CandidatesReport, classify, UNCHECKED } from "./candidates.js";
import type { Ref, RefsReport, Stream } from "./refs.js";
import { emptyState, type State } from "./state.js";

const r = (id: string): Ref => ({ kind: "t", id, groups: {} });

function stream(
	status: string | null,
	recorded: Ref[],
	discovered: Ref[],
	quiet: number | null,
): Stream {
	return {
		entry: null,
		frontmatter: status !== null,
		status,
		recorded_refs: recorded,
		discovered_refs: discovered,
		ignored_refs: [],
		unclassified: [],
		last_change: quiet === null ? null : "2026-01-01",
		last_change_source: "git",
		quiet_days: quiet,
	};
}

function state(): State {
	const st = emptyState();
	const put = (id: string, s: string, done: boolean | null) => {
		st.refs[`t:${id}`] = { state: s, done, checked_at: "2026-01-01" };
	};
	put("T-1", "Done", true);
	put("T-2", "Done", true);
	put("T-3", "In Progress", false);
	put("T-4", "exit-1", null);
	return st;
}

const report = (streams: Record<string, Stream>): RefsReport => ({
	streams,
	active_refs: [],
});
const classOf = (got: CandidatesReport, name: string) =>
	got.streams[name]?.classification;

describe("candidates", () => {
	it("classifies all four kinds", () => {
		const got = classify(
			report({
				"working/cand": stream(null, [r("T-1")], [r("T-2")], 20),
				"working/blocked": stream("active", [r("T-1"), r("T-4")], [], 30),
				"working/abandoned": stream(null, [], [], 14),
				"working/notdone": stream(null, [r("T-1"), r("T-3")], [], 40),
				"working/recent": stream(null, [r("T-1")], [], 3),
				"working/fresh": stream(null, [], [], 1),
				"working/empty": stream(null, [], [], null),
				"working/finished": stream("done", [r("T-4")], [], 99),
			}),
			state(),
			14,
		);
		expect(classOf(got, "working/cand")).toBe("candidate");
		expect(classOf(got, "working/blocked")).toBe("blocked");
		expect(classOf(got, "working/abandoned")).toBe("possibly_abandoned");
		for (const n of ["notdone", "recent", "fresh", "empty"]) {
			expect(classOf(got, `working/${n}`)).toBe("active");
		}
		expect(got.streams["working/blocked"]?.blocked_by).toEqual([
			{ ref: "t:T-4", state: "exit-1" },
		]);
		expect(got.streams["working/finished"]).toBeUndefined();
		expect(got.inactive).toEqual({ "working/finished": "done" });
		expect(got.summary).toEqual({
			candidate: 1,
			blocked: 1,
			possibly_abandoned: 1,
			active: 4,
		});
	});

	it("an unchecked ref blocks even when quiet", () => {
		const got = classify(
			report({ "working/s": stream(null, [r("T-1")], [r("T-9")], 50) }),
			state(),
			14,
		);
		const s = got.streams["working/s"];
		expect(s?.classification).toBe("blocked");
		expect(s?.blocked_by?.[0]).toEqual({ ref: "t:T-9", state: UNCHECKED });
		expect(s?.refs[1]?.source).toBe("discovered");
		expect(s?.refs[1]?.checked_at).toBeNull();
	});

	it("blocked wins over not done; JSON shape", () => {
		const got = classify(
			report({ "working/s": stream(null, [r("T-3"), r("T-4")], [], 2) }),
			state(),
			14,
		);
		const json = JSON.parse(JSON.stringify(got));
		expect(json.quiet_days_threshold).toBe(14);
		expect(json.streams["working/s"].classification).toBe("blocked");
		expect(json.streams["working/s"].blocked_by[0].ref).toBe("t:T-4");
		expect(json.streams["working/s"].refs[0].source).toBe("recorded");
		expect(json.summary.possibly_abandoned).toBe(0);
		const quiet = classify(
			report({ "working/q": stream(null, [r("T-1")], [], 30) }),
			state(),
			14,
		);
		expect(
			Object.keys(JSON.parse(JSON.stringify(quiet)).streams["working/q"]),
		).not.toContain("blocked_by");
	});
});
