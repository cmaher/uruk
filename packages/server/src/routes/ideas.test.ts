import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { testApp } from "../testing.js";

test("ideas: create, list, get, update, drop, restore and promote", async () => {
	const t = testApp();
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	const add = (title: string, project?: string) =>
		t.ok(routes.createIdea, {}, { body: { title, project } });
	expect(await add("a", "gs")).toMatchObject({ id: "gs-I1", project: "gs" });
	expect(await add("b")).toMatchObject({ id: "I-1", project: null });
	const list = async (query: Record<string, string> = {}) =>
		(await t.ok(routes.listIdeas, {}, { query })).map((i) => i.id);
	expect(await list()).toEqual(["I-1", "gs-I1"]);
	expect(await list({ project: "gs" })).toEqual(["gs-I1"]);
	expect(await list({ general: "true" })).toEqual(["I-1"]);

	expect(await t.ok(routes.dropIdea, { ref: "I-1" })).toMatchObject({
		status: "dropped",
	});
	expect(await list()).toEqual(["gs-I1"]);
	expect(await list({ status: "open,dropped" })).toEqual(["I-1", "gs-I1"]);
	await t.ok(routes.restoreIdea, { ref: "I-1" });
	expect(
		await t.ok(
			routes.updateIdea,
			{ ref: "I-1" },
			{ body: { title: "c", project: "gs" } },
		),
	).toMatchObject({ id: "gs-I2", title: "c" });
	expect(
		await t.ok(routes.promoteIdea, { ref: "i-1" }, { body: { to: "roadmap" } }),
	).toMatchObject({ id: "gs-I2", promoted_to: "gs-R1" });
	expect(await t.ok(routes.getRoadmap, { ref: "gs-R1" })).toMatchObject({
		idea: "gs-I2",
	});
	expect(await t.ok(routes.getIdea, { ref: "I-1" })).toMatchObject({
		id: "gs-I2",
		status: "promoted",
	});
});

test("idea errors: conflict, not_found and strict bodies", async () => {
	const t = testApp();
	await t.ok(routes.createIdea, {}, { body: { title: "a" } });
	expect(await t.fail(routes.restoreIdea, { ref: "I-1" })).toMatchObject({
		status: 409,
		code: "conflict",
	});
	expect(await t.fail(routes.getIdea, { ref: "I-9" })).toMatchObject({
		status: 404,
	});
	for (const [route, body] of [
		[routes.promoteIdea, { to: "ticket" }],
		[routes.promoteIdea, { to: "roadmap", roadmap: "R-1" }],
		[routes.updateIdea, { status: "dropped" }],
	] as const) {
		expect(await t.fail(route, { ref: "I-1" }, { body })).toMatchObject({
			status: 400,
			code: "invalid_argument",
		});
	}
});
