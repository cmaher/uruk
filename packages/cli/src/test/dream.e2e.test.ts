import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { dreamSetup } from "./dream-fixture.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();
const setup = () => dreamSetup(e2e());

test("dream resolves the cwd's brain and checks ticket refs through uruk", async () => {
	const { json, run, brain, cwd } = await setup();
	await json(["ticket", "create", "one", "-p", "gs"]);
	await json(["ticket", "create", "two", "-p", "gs"]);
	// gs-1 is cited by the active stream working/s.md: closing it nudges.
	const close = await run(["ticket", "close", "gs-1"]);
	expect(close.code).toBe(0);
	expect(close.stderr).toBe(
		"brain main has streams ready to consolidate: run `uruk dream start --brain main`\n",
	);
	// gs-3 is in no stream: no nudge (json() requires empty stderr).
	await json(["ticket", "create", "three", "-p", "gs"]);
	await json(["ticket", "close", "gs-3"]);

	expect(await json(["dream", "path"], { cwd })).toEqual({ brain });
	expect(await json(["dream", "path", "--project", "gs"])).toEqual({
		brain: join(brain, "projects/gs"),
	});
	const text = await run(["dream", "path"], { cwd });
	expect(text.stdout).toBe(`${brain}\n`);

	const cfg = await json<{ folders: unknown[] }>(["dream", "config"], { cwd });
	expect(cfg.folders).toHaveLength(2);

	const refs = await json<{ active_refs: { id: string }[] }>(
		["dream", "refs"],
		{
			cwd,
		},
	);
	expect(refs.active_refs.map((r) => r.id)).toEqual(["gs-1", "gs-2", "gs-99"]);

	const check = await json<{
		summary: Record<string, number>;
		refs: Record<string, { state: string; done: boolean | null }>;
	}>(["dream", "check", "--brain", "main"]);
	expect(check.summary).toMatchObject({
		total: 3,
		done: 1,
		not_done: 1,
		unknown: 1,
	});
	expect(check.refs["ticket:gs-1"]).toMatchObject({
		state: "closed",
		done: true,
	});
	expect(check.refs["ticket:gs-2"]).toMatchObject({
		state: "open",
		done: false,
	});
	expect(check.refs["ticket:gs-99"]).toMatchObject({
		state: "missing",
		done: null,
	});
	const state = JSON.parse(
		readFileSync(join(brain, ".dream/state.json"), "utf8"),
	);
	expect(Object.keys(state.refs)).toHaveLength(3);

	const tried = await json<{ state: string; argv: null }>(
		["dream", "try", "ticket", "gs-2"],
		{ cwd },
	);
	expect(tried).toMatchObject({ state: "open", argv: null });

	const review = await json<{ pick: string[] }>(["dream", "review"], { cwd });
	expect(review.pick).toEqual(["projects/gs/reference/a.md"]);
	const recs = await json<Record<string, { interval_days: number }>>(
		[
			"dream",
			"reviewed",
			"projects/gs/reference/a.md",
			"changed",
			"--note",
			"x",
		],
		{ cwd },
	);
	expect(recs["projects/gs/reference/a.md"]?.interval_days).toBe(15);

	const status = await json<{ report: null; uncommitted: { dream: string[] } }>(
		["dream", "status"],
		{ cwd },
	);
	expect(status.report).toBeNull();
	expect(status.uncommitted.dream).toEqual([".dream/state.json"]);

	for (const sub of ["lint", "candidates", "harvest"]) {
		const res = await run(["--output", "json", "dream", sub], { cwd });
		expect(res.code, `${sub}: ${res.stderr}`).toBe(0);
	}
});

test("dream usage errors exit 2; dream failures exit 1", async () => {
	const { run, cwd, dir } = await setup();
	const noProject = await run(["dream", "lint"], { cwd: dir });
	expect(noProject.code).toBe(2);
	expect(noProject.stderr).toContain("no project for");
	expect(noProject.stderr).toContain("--brain <name>");

	const badOutcome = await run(["dream", "reviewed", "a.md", "maybe"], { cwd });
	expect(badOutcome.code).toBe(2);
	expect(badOutcome.stderr).toContain("must be the outcome");

	const notDurable = await run(["dream", "reviewed", "../x.md", "changed"], {
		cwd,
	});
	expect(notDurable.code).toBe(1);
	expect(notDurable.stderr).toContain("not a durable doc");

	const badAt = await run(
		["dream", "reviewed", "a.md", "changed", "--at", "nope"],
		{
			cwd,
		},
	);
	expect(badAt.code).toBe(1);
	expect(badAt.stderr).toContain("expected <repo>=<sha>");

	const unknownBrain = await run(["dream", "lint", "--brain", "nope"]);
	expect(unknownBrain.code).toBe(1);
});
