import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { testApp } from "../testing.js";

test("create, list, get, update and rename projects", async () => {
	const t = testApp();
	const created = await t.ok(
		routes.createProject,
		{},
		{
			body: { key: "gs", root_dir: "/src/gs" },
		},
	);
	expect(created).toMatchObject({ key: "gs", name: "gs", root_dir: "/src/gs" });

	expect(await t.ok(routes.listProjects)).toHaveLength(1);
	expect(await t.ok(routes.getProject, { key: "gs" })).toMatchObject({
		key: "gs",
	});
	expect(
		await t.ok(
			routes.updateProject,
			{ key: "gs" },
			{
				body: { name: "Gstation", root_dir: null },
			},
		),
	).toMatchObject({ name: "Gstation", root_dir: null });
	expect(
		await t.ok(
			routes.renameProject,
			{ key: "gs" },
			{ body: { new_key: "gx" } },
		),
	).toMatchObject({ key: "gx" });
});

test("project errors map to not_found and conflict", async () => {
	const t = testApp();
	expect(await t.fail(routes.getProject, { key: "nope" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	expect(
		await t.fail(routes.createProject, {}, { body: { key: "gs" } }),
	).toMatchObject({ status: 409, code: "conflict" });
});

test("resolve maps a cwd to the project and repo", async () => {
	const t = testApp();
	await t.ok(
		routes.createProject,
		{},
		{ body: { key: "gs", root_dir: "/src/gs" } },
	);
	await t.ok(routes.createRepo, { key: "gs" }, { body: { name: "api" } });
	expect(
		await t.ok(routes.resolveCwd, {}, { query: { cwd: "/src/gs/api/lib" } }),
	).toMatchObject({
		project: { key: "gs" },
		repo: { name: "api", path: "api" },
	});
	expect(
		await t.ok(routes.resolveCwd, {}, { query: { cwd: "/elsewhere" } }),
	).toBeNull();
});

test("create, list and delete repos", async () => {
	const t = testApp();
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	expect(
		await t.ok(
			routes.createRepo,
			{ key: "gs" },
			{
				body: { name: "web", path: "apps/web" },
			},
		),
	).toEqual({ project: "gs", name: "web", path: "apps/web" });
	expect(await t.ok(routes.listRepos, { key: "gs" })).toHaveLength(1);
	expect(await t.ok(routes.deleteRepo, { key: "gs", name: "web" })).toEqual({
		project: "gs",
		name: "web",
		path: "apps/web",
	});
	expect(await t.ok(routes.listRepos, { key: "gs" })).toEqual([]);
	expect(
		await t.fail(routes.deleteRepo, { key: "gs", name: "web" }),
	).toMatchObject({ status: 404, code: "not_found" });
});

test("archive and unarchive through update; list keeps archived projects", async () => {
	const t = testApp();
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	const archived = await t.ok(
		routes.updateProject,
		{ key: "gs" },
		{ body: { archived: true } },
	);
	expect(archived.archived_at).toEqual(expect.any(String));
	expect(await t.ok(routes.listProjects)).toEqual([
		expect.objectContaining({ key: "gs", archived_at: archived.archived_at }),
	]);
	expect(
		await t.ok(
			routes.updateProject,
			{ key: "gs" },
			{ body: { archived: false } },
		),
	).toMatchObject({ archived_at: null });
});
