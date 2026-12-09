import { type ChangeEvent, routes } from "@uruk/contract";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;
let events: ChangeEvent[];

beforeEach(() => {
	t = testApp();
	events = [];
	t.hub.subscribe((e) => events.push(e));
});

test("views: create, get, list, update, rank and delete, each an event", async () => {
	expect(
		await t.ok(
			routes.createView,
			{},
			{ body: { name: "Mine", query: "project:gs", columns: ["id", "title"] } },
		),
	).toMatchObject({ id: "V-1", name: "Mine", columns: ["id", "title"] });
	await t.ok(routes.createView, {}, { body: { name: "Bugs", query: "" } });
	expect(await t.ok(routes.getView, { ref: "Mine" })).toMatchObject({
		id: "V-1",
	});
	expect(
		await t.ok(
			routes.updateView,
			{ ref: "V-1" },
			{ body: { query: "is:ready" } },
		),
	).toMatchObject({ query: "is:ready" });
	await t.ok(routes.rankView, { ref: "V-2" }, { body: { before: "V-1" } });
	expect((await t.ok(routes.listViews)).map((v) => v.id)).toEqual([
		"V-2",
		"V-1",
	]);
	expect(await t.ok(routes.deleteView, { ref: "V-1" })).toMatchObject({
		id: "V-1",
		name: "Mine",
	});
	expect((await t.ok(routes.listViews)).map((v) => v.id)).toEqual(["V-2"]);
	expect(events).toEqual(
		["V-1", "V-2", "V-1", "V-2", "V-1"].map((id) => ({
			kind: "view",
			ids: [id],
		})),
	);
});

test("a view query that does not parse is invalid_argument with its span", async () => {
	const err = await t.fail(
		routes.createView,
		{},
		{ body: { name: "Bad", query: "status:open bogus:1" } },
	);
	expect(err).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(err.message).toMatch(/unknown key: bogus.*\(at 12-17\)/);
	expect(events).toEqual([]);
});

test("unknown columns, unknown views and duplicate names are errors", async () => {
	expect(
		await t.fail(
			routes.createView,
			{},
			{
				body: { name: "X", query: "", columns: ["nope"] },
			},
		),
	).toMatchObject({ code: "invalid_argument" });
	expect(await t.fail(routes.getView, { ref: "V-9" })).toMatchObject({
		code: "not_found",
	});
	await t.ok(routes.createView, {}, { body: { name: "X", query: "" } });
	expect(
		await t.fail(routes.createView, {}, { body: { name: "X", query: "" } }),
	).toMatchObject({ code: "conflict" });
	expect(await t.fail(routes.deleteView, { ref: "V-9" })).toMatchObject({
		code: "not_found",
	});
	expect(events).toEqual([{ kind: "view", ids: ["V-1"] }]);
});
