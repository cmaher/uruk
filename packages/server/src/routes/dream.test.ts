import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routes } from "@uruk/contract";
import { afterEach, expect, test } from "vitest";
import { testApp } from "../testing.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

test("links, dream runs start, list and finish", async () => {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "uruk-dream-")));
	dirs.push(path);
	mkdirSync(join(path, "projects/aa"), { recursive: true });
	writeFileSync(join(path, "projects/aa/x.md"), "[s](../../shared/y.md)\n");
	const t = testApp();
	await t.ok(routes.createBrain, {}, { body: { name: "main", path } });
	const links = await t.ok(routes.brainLinks, { name: "main" });
	expect(links.map((l) => [l.kind, l.sections])).toEqual([
		["markdown", ["projects/aa", "shared"]],
	]);
	expect(await t.ok(routes.listDreamRuns, { name: "main" })).toEqual({
		runs: [],
		new_links: 1,
	});
	const run = await t.ok(
		routes.startDreamRun,
		{ name: "main" },
		{ body: { rex_block: "block:1" } },
	);
	expect(run).toMatchObject({
		brain: "main",
		rex_block: "block:1",
		outcome: null,
	});
	expect(
		await t.ok(
			routes.finishDreamRun,
			{ name: "main" },
			{ body: { outcome: "abandoned" } },
		),
	).toMatchObject({ id: run.id, outcome: "abandoned" });
	expect(
		await t.fail(
			routes.finishDreamRun,
			{ name: "main" },
			{ body: { outcome: "ok" } },
		),
	).toMatchObject({ status: 404, code: "not_found" });
	expect(
		await t.fail(
			routes.finishDreamRun,
			{ name: "main" },
			{ body: { outcome: "meh" } },
		),
	).toMatchObject({ status: 400 });
	expect(await t.fail(routes.brainLinks, { name: "nope" })).toMatchObject({
		status: 404,
	});
});
