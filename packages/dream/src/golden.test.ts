import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	dreamCandidates,
	dreamCheck,
	dreamConfig,
	dreamHarvest,
	dreamLint,
	dreamRefs,
	dreamReview,
	dreamReviewed,
	dreamStatus,
	dreamTry,
} from "./index.js";

// Goldens are `ur dream <sub> --output json` on fixtures/flat, made by scripts/goldens.sh.
const pkg = join(import.meta.dirname, "..");
const goldens = join(pkg, "fixtures", "goldens");

function golden(name: string): unknown {
	return JSON.parse(readFileSync(join(goldens, `${name}.json`), "utf8"));
}

/** Plain JSON, so key order and `undefined` don't matter to `toEqual`. */
function json(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value));
}

type Obj = Record<string, unknown>;

/** Drop what depends on the day the goldens were made: quiet days, non-git dates, check dates. */
function normalizeRefs(report: unknown): unknown {
	const r = json(report) as { streams: Record<string, Obj> };
	for (const s of Object.values(r.streams)) {
		delete s.quiet_days;
		if (s.last_change_source !== "git") delete s.last_change;
	}
	return r;
}

function normalizeChecked(report: unknown, key: string): unknown {
	const r = json(report) as Record<string, Record<string, Obj>>;
	for (const v of Object.values(r[key] ?? {})) delete v.checked_at;
	delete (r as Obj).last_run;
	return r;
}

/** Drop day-dependent review dates; the docs' order and the pick still compare. */
function normalizeReview(report: unknown): unknown {
	const r = json(report) as { docs: Obj[] };
	for (const d of r.docs) {
		delete d.due;
		delete d.overdue_days;
		delete d.last_reviewed;
	}
	return r;
}

function maskDates(value: unknown): unknown {
	return JSON.parse(
		JSON.stringify(value).replace(/\d{4}-\d{2}-\d{2}/g, "DATE"),
	);
}

describe("parity with ur dream on the flat fixture", () => {
	let root: string;
	let brain: string;

	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), "dream-golden-"));
		brain = join(root, "brain");
		const setup = spawnSync(
			join(pkg, "fixtures", "setup.sh"),
			[join(pkg, "fixtures", "flat"), brain],
			{ encoding: "utf8" },
		);
		expect(setup.status, setup.stderr).toBe(0);
	});

	afterAll(() => rmSync(root, { recursive: true, force: true }));

	it("config", () => {
		expect(json(dreamConfig(brain))).toEqual(golden("config"));
	});

	it("lint", () => {
		expect(json(dreamLint(brain))).toEqual(golden("lint"));
	});

	it("refs", () => {
		expect(normalizeRefs(dreamRefs(brain))).toEqual(
			normalizeRefs(golden("refs")),
		);
	});

	it("check and the state file it writes", async () => {
		const report = await dreamCheck(brain);
		expect(normalizeChecked(report, "refs")).toEqual(
			normalizeChecked(golden("check"), "refs"),
		);
		const state = JSON.parse(
			readFileSync(join(brain, ".dream", "state.json"), "utf8"),
		);
		expect(normalizeChecked(state, "refs")).toEqual(
			normalizeChecked(golden("state"), "refs"),
		);
		// Byte for byte, once the dates are masked: ur reads what this writes and vice versa.
		const mask = (t: string) => t.replace(/\d{4}-\d{2}-\d{2}/g, "DATE");
		expect(
			mask(readFileSync(join(brain, ".dream", "state.json"), "utf8")),
		).toBe(mask(readFileSync(join(goldens, "state.json"), "utf8")));
	});

	it("candidates", () => {
		const strip = (v: unknown) => {
			const r = json(v) as { streams: Record<string, Obj> };
			for (const st of Object.values(r.streams)) {
				delete st.quiet_days;
				delete st.last_change;
			}
			return r;
		};
		expect(strip(dreamCandidates(brain))).toEqual(strip(golden("candidates")));
	});

	it("status", () => {
		expect(json(dreamStatus(brain))).toEqual(golden("status"));
	});

	it.each(["harvest", "harvest-again"])("%s", (name) => {
		const got = JSON.parse(
			JSON.stringify(dreamHarvest(brain)).split(brain).join("<BRAIN>"),
		) as Obj;
		const want = golden(name) as Obj;
		delete got.as_of;
		delete want.as_of;
		expect(got).toEqual(want);
	});

	it("review, reviewed, review again", () => {
		expect(normalizeReview(dreamReview(brain))).toEqual(
			normalizeReview(golden("review")),
		);
		const recs = dreamReviewed(
			brain,
			["reference/deep/leaf.md", "./reference/indexed.md"],
			"unchanged",
			{ note: "checked" },
		);
		expect(maskDates(recs)).toEqual(maskDates(golden("reviewed")));
		expect(normalizeReview(dreamReview(brain))).toEqual(
			normalizeReview(golden("review-after")),
		);
	});

	it.each([
		["try-ticket", "ticket", "EX-2"],
		["try-pr", "pr", "PR #7"],
		["try-bad", "pr", "nope"],
	])("%s", async (name, kind, text) => {
		expect(json(await dreamTry(brain, kind, text))).toEqual(golden(name));
	});
});
