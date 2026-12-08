import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routes } from "@uruk/contract";
import { afterEach, expect, test } from "vitest";
import { testApp } from "../testing.js";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("reindex and search brain docs", async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "uruk-brain-")));
	writeFileSync(join(dir, "a.md"), "# Alpha\nthe quokka note");
	const t = testApp();
	await t.ok(routes.createBrain, {}, { body: { name: "m", path: dir } });
	expect(await t.ok(routes.reindexBrains, {}, { body: {} })).toEqual([
		{ brain: "m", indexed: 1, removed: 0, skipped: 0, missing: false },
	]);
	expect(
		await t.ok(routes.reindexBrains, {}, { body: { brain: "m" } }),
	).toEqual([
		{ brain: "m", indexed: 0, removed: 0, skipped: 0, missing: false },
	]);
	expect(
		await t.ok(routes.searchBrains, {}, { query: { q: "quokka", limit: "5" } }),
	).toEqual([
		{
			brain: "m",
			rel_path: "a.md",
			abs_path: join(dir, "a.md"),
			title: "Alpha",
			snippet: "# Alpha\nthe «quokka» note",
		},
	]);
});

test("brain doc errors map to status codes", async () => {
	const t = testApp();
	await t.ok(routes.createBrain, {}, { body: { name: "m", path: "/nope/m" } });
	expect(
		await t.fail(routes.reindexBrains, {}, { body: { brain: "m" } }),
	).toMatchObject({ status: 404, code: "not_found" });
	expect(
		await t.fail(routes.searchBrains, {}, { query: { q: "" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(
		await t.fail(routes.searchBrains, {}, { query: { q: '"(*' } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(
		await t.fail(routes.searchBrains, {}, { query: { q: "x", limit: "0" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(
		await t.fail(routes.searchBrains, {}, { query: { q: "x".repeat(1001) } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(
		await t.fail(routes.searchBrains, {}, { query: { q: "\u0000" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(await t.ok(routes.reindexBrains, {}, { body: {} })).toEqual([
		{ brain: "m", indexed: 0, removed: 0, skipped: 0, missing: true },
	]);
	expect(await t.ok(routes.searchBrains, {}, { query: { q: "x" } })).toEqual(
		[],
	);
});
