import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	dreamCheck,
	dreamConfig,
	dreamLint,
	dreamRefs,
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

	it.each([
		["try-ticket", "ticket", "EX-2"],
		["try-pr", "pr", "PR #7"],
		["try-bad", "pr", "nope"],
	])("%s", async (name, kind, text) => {
		expect(json(await dreamTry(brain, kind, text))).toEqual(golden(name));
	});
});
