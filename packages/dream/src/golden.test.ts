import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitEnv } from "./git-env.js";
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
import { daysBetween, localDate } from "./refs.js";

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

const DATE = /\d{4}-\d{2}-\d{2}/g;
const INSTANT = /\d{4}-\d{2}-\d{2}T[0-9:.]+\+00:00/g;
/** The day the goldens were made: `check` wrote it as `last_run`. */
const MADE_ON = (
	JSON.parse(readFileSync(join(goldens, "state.json"), "utf8")) as Obj
).last_run as string;
const TODAY = localDate(new Date());

/**
 * Dates on or after `today` (the day the output was made) as offsets from it, so dates that
 * follow the clock compare across days while the fixture's fixed (git, frontmatter, seeded
 * state) dates, all earlier, still compare as written.
 */
function relDates(text: string, today: string): string {
	return text.replace(DATE, (d) =>
		d >= today ? `today+${daysBetween(today, d)}` : d,
	);
}

/** `value` as plain JSON with clock-following dates relative to `today`. */
function rel(value: unknown, today: string): unknown {
	return JSON.parse(relDates(JSON.stringify(value), today));
}

/**
 * Check a day count against today (`quiet_days`, `overdue_days`: today minus `date`), then drop
 * it: it changes daily even for fixed dates.
 */
function dropDays(o: Obj, days: string, date: string, today: string): void {
	const d = o[date];
	if (typeof d === "string") expect(o[days]).toBe(daysBetween(d, today));
	delete o[days];
}

function streams(report: unknown, today: string): unknown {
	const r = JSON.parse(JSON.stringify(report)) as {
		streams: Record<string, Obj>;
	};
	for (const st of Object.values(r.streams)) {
		dropDays(st, "quiet_days", "last_change", today);
	}
	return rel(r, today);
}

function review(report: unknown, today: string): unknown {
	const r = JSON.parse(JSON.stringify(report)) as { docs: Obj[] };
	for (const d of r.docs) dropDays(d, "overdue_days", "due", today);
	return rel(r, today);
}

/** ur's `state.json` text with run instants masked and dates relative. */
function stateText(text: string, today: string): string {
	return relDates(text.replace(INSTANT, "INSTANT"), today);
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
			{ encoding: "utf8", env: gitEnv() },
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
		expect(streams(dreamRefs(brain), TODAY)).toEqual(
			streams(golden("refs"), MADE_ON),
		);
	});

	it("check and the state file it writes", async () => {
		const report = await dreamCheck(brain);
		expect(rel(report, TODAY)).toEqual(rel(golden("check"), MADE_ON));
		// Byte for byte, once the dates are relative: ur reads what this writes and vice versa.
		expect(
			stateText(
				readFileSync(join(brain, ".dream", "state.json"), "utf8"),
				TODAY,
			),
		).toBe(
			stateText(readFileSync(join(goldens, "state.json"), "utf8"), MADE_ON),
		);
	});

	it("candidates", () => {
		expect(streams(dreamCandidates(brain), TODAY)).toEqual(
			streams(golden("candidates"), MADE_ON),
		);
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

	it("the state file harvest writes", () => {
		const got = readFileSync(join(brain, ".dream", "state.json"), "utf8")
			.split(brain)
			.join("<BRAIN>");
		const want = readFileSync(join(goldens, "state-harvest.json"), "utf8");
		expect(stateText(got, TODAY)).toBe(stateText(want, MADE_ON));
	});

	it("review, reviewed, review again", () => {
		expect(review(dreamReview(brain), TODAY)).toEqual(
			review(golden("review"), MADE_ON),
		);
		const recs = dreamReviewed(
			brain,
			["reference/deep/leaf.md", "./reference/indexed.md"],
			"unchanged",
			{ note: "checked" },
		);
		expect(rel(recs, TODAY)).toEqual(rel(golden("reviewed"), MADE_ON));
		expect(review(dreamReview(brain), TODAY)).toEqual(
			review(golden("review-after"), MADE_ON),
		);
		const at = dreamReviewed(brain, ["reference/orphan.md"], "changed", {
			at: ["example-repo=HEAD~1"],
		});
		expect(rel(at, TODAY)).toEqual(rel(golden("reviewed-at"), MADE_ON));
		expect(review(dreamReview(brain), TODAY)).toEqual(
			review(golden("review-at"), MADE_ON),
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
