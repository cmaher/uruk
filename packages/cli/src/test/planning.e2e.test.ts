import type { Feature, Roadmap, TicketDetail } from "@uruk/contract";
import { expect, test } from "vitest";
import { useE2e } from "./harness.js";

const e2e = useE2e();

test("roadmap -> features -> tickets in two projects; show and rank", async () => {
	const { json, run } = e2e();
	await json(["project", "add", "gs"]);
	await json(["project", "add", "ot"]);

	const top = (await json<Roadmap>(["roadmap", "create", "2027"])).id;
	const sub = (
		await json<Roadmap>(["roadmap", "create", "Q1", "--parent", top])
	).id;
	const f1 = (
		await json<Feature>(["feature", "create", "Search", "--roadmap", sub])
	).id;
	const f2 = (
		await json<Feature>([
			"feature",
			"create",
			"Sync",
			"--roadmap",
			sub,
			"--status",
			"planned",
		])
	).id;

	const t1 = await json<TicketDetail>([
		"ticket",
		"create",
		"Index",
		"-p",
		"gs",
		"--feature",
		f1,
	]);
	await json(["ticket", "create", "API", "-p", "ot", "--feature", f1]);
	await json(["ticket", "close", t1.id]);

	const feature = await json<Feature>(["feature", "show", f1]);
	expect(feature.ticket_counts).toMatchObject({ open: 1, closed: 1 });
	const shown = await run(["feature", "show", f1]);
	expect(shown.stdout).toMatch(/^gs:\n {2}ID .*\n {2}gs-1 +task +closed/m);
	expect(shown.stdout).toMatch(/^ot:\n {2}ID .*\n {2}ot-1 +task +open/m);

	const listed = await json<Feature[]>(["feature", "list", "--roadmap", sub]);
	expect(listed.map((f) => f.id)).toEqual([f1, f2]);
	await json(["feature", "rank", f2, "--before", f1]);
	const reranked = await json<Feature[]>(["feature", "list", "--roadmap", sub]);
	expect(reranked.map((f) => f.id)).toEqual([f2, f1]);
	expect(
		(await json<Feature[]>(["feature", "list", "--status", "planned"])).map(
			(f) => f.id,
		),
	).toEqual([f2]);

	const topShown = await json<Roadmap>(["roadmap", "show", top]);
	expect(topShown.ticket_counts).toMatchObject({ open: 1, closed: 1 });
	const topText = await run(["roadmap", "show", top]);
	expect(topText.stdout).toContain(`Roadmaps:\n  ID`);
	expect(topText.stdout).toMatch(
		new RegExp(`^ {2}${sub} +backlog +${top}`, "m"),
	);
	const subText = await run(["roadmap", "show", sub]);
	expect(subText.stdout).toMatch(
		new RegExp(`Features:\n {2}ID .*\n {2}${f2} `),
	);

	const r2 = (await json<Roadmap>(["roadmap", "create", "2028"])).id;
	await json(["roadmap", "rank", r2, "--before", top]);
	const roots = await json<Roadmap[]>(["roadmap", "list"]);
	expect(roots.map((r) => r.id).slice(0, 2)).toEqual([r2, top]);
});

test("update and clear plan fields; usage errors", async () => {
	const { json, run } = e2e();
	const r = (await json<Roadmap>(["roadmap", "create", "R"])).id;
	const child = (await json<Roadmap>(["roadmap", "create", "C"])).id;
	const f = (await json<Feature>(["feature", "create", "F", "--roadmap", r]))
		.id;

	const updated = await json<Feature>([
		"feature",
		"update",
		f,
		"--title",
		"F2",
		"--status",
		"in_progress",
		"--no-roadmap",
	]);
	expect(updated).toMatchObject({
		title: "F2",
		status: "in_progress",
		roadmap: null,
	});

	expect(
		(await json<Roadmap>(["roadmap", "update", child, "--parent", r])).parent,
	).toBe(r);
	expect(
		(await json<Roadmap>(["roadmap", "update", child, "--unparent"])).parent,
	).toBeNull();

	expect((await run(["feature", "update", f, "--status", "done"])).code).toBe(
		2,
	);
	expect((await run(["feature", "rank", f])).code).toBe(2);
	const cycle = await run(["roadmap", "update", r, "--parent", r]);
	expect(cycle.code).toBe(1);
	expect(cycle.stderr).toMatch(/^error\[/);
});
