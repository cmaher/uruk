import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { testApp } from "../testing.js";

test("create, list, get, update and delete brains", async () => {
	const t = testApp();
	expect(
		await t.ok(
			routes.createBrain,
			{},
			{ body: { name: "ydn", path: "/b/ydn", default_for: "/h/ydn" } },
		),
	).toMatchObject({ name: "ydn", path: "/b/ydn", remote: null });
	expect(await t.ok(routes.listBrains)).toHaveLength(1);
	expect(await t.ok(routes.getBrain, { name: "ydn" })).toMatchObject({
		default_for: "/h/ydn",
	});
	expect(
		await t.ok(
			routes.updateBrain,
			{ name: "ydn" },
			{ body: { remote: "git@x:y.git", default_for: null } },
		),
	).toMatchObject({ remote: "git@x:y.git", default_for: null });
	expect(await t.ok(routes.deleteBrain, { name: "ydn" })).toMatchObject({
		name: "ydn",
	});
	expect(await t.ok(routes.listBrains)).toEqual([]);
});

test("brain errors map to status codes", async () => {
	const t = testApp();
	expect(await t.fail(routes.getBrain, { name: "nope" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
	expect(
		await t.fail(routes.createBrain, {}, { body: { name: "m", path: "rel" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	await t.ok(routes.createBrain, {}, { body: { name: "m", path: "/b/m" } });
	expect(
		await t.fail(routes.createBrain, {}, { body: { name: "m", path: "/b/x" } }),
	).toMatchObject({ status: 409, code: "conflict" });
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	await t.ok(routes.updateProject, { key: "gs" }, { body: { brain: "m" } });
	expect(await t.fail(routes.deleteBrain, { name: "m" })).toMatchObject({
		status: 409,
		code: "conflict",
	});
});

test("project update sets and clears the brain fields", async () => {
	const t = testApp();
	await t.ok(routes.createBrain, {}, { body: { name: "m", path: "/b/m" } });
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	expect(
		await t.ok(
			routes.updateProject,
			{ key: "gs" },
			{ body: { brain: "m", brain_section: "work/gs" } },
		),
	).toMatchObject({
		brain: "m",
		brain_section: "work/gs",
		brain_dir: "/b/m/work/gs",
	});
	expect(
		await t.ok(routes.updateProject, { key: "gs" }, { body: { brain: null } }),
	).toMatchObject({ brain: null, brain_section: null, brain_dir: null });
});
