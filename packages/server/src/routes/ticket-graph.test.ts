import { routes } from "@uruk/contract";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;

beforeEach(async () => {
	t = testApp();
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	for (const title of ["epic", "a", "b"]) {
		await t.ok(
			routes.createTicket,
			{},
			{
				body: {
					project: "gs",
					title,
					...(title === "epic" ? {} : { parent: "gs-1" }),
				},
			},
		);
	}
});

test("set and delete meta", async () => {
	expect(
		await t.ok(
			routes.setMeta,
			{ ref: "gs-1", key: "pr" },
			{ body: { value: "42" } },
		),
	).toMatchObject({ meta: { pr: "42" } });
	expect(
		await t.ok(routes.deleteMeta, { ref: "gs-1", key: "pr" }),
	).toMatchObject({ meta: {} });
	expect(
		await t.fail(routes.deleteMeta, { ref: "gs-1", key: "pr" }),
	).toMatchObject({ status: 404, code: "not_found" });
	expect(
		await t.fail(
			routes.setMeta,
			{ ref: "gs-9", key: "pr" },
			{ body: { value: "1" } },
		),
	).toMatchObject({ status: 404, code: "not_found" });
});

test("add and list activities, filtered by author", async () => {
	expect(
		await t.ok(
			routes.addActivity,
			{ ref: "gs-1" },
			{
				body: { author: "ci", message: "failed", meta: { run: "7" } },
			},
		),
	).toMatchObject({ author: "ci", message: "failed", meta: { run: "7" } });
	await t.ok(
		routes.addActivity,
		{ ref: "gs-1" },
		{
			body: { author: "me", message: "note" },
		},
	);
	expect(await t.ok(routes.listActivities, { ref: "gs-1" })).toHaveLength(2);
	expect(
		await t.ok(
			routes.listActivities,
			{ ref: "gs-1" },
			{ query: { author: "ci" } },
		),
	).toHaveLength(1);
	expect(
		await t.fail(
			routes.addActivity,
			{ ref: "gs-1" },
			{ body: { author: "me" } },
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});

test("blocks: add, cycle conflict, ready and remove", async () => {
	expect(
		await t.ok(routes.addBlock, { ref: "gs-3", blockerRef: "gs-2" }),
	).toMatchObject({
		blocked: true,
		edges: [{ kind: "blocks", direction: "incoming", other: "gs-2" }],
	});
	expect(
		await t.fail(routes.addBlock, { ref: "gs-2", blockerRef: "gs-3" }),
	).toMatchObject({ status: 409, code: "cycle" });
	expect(
		(await t.ok(routes.readyTickets, { ref: "gs-1" })).map((x) => x.id),
	).toEqual(["gs-2"]);
	expect(
		await t.ok(routes.removeBlock, { ref: "gs-3", blockerRef: "gs-2" }),
	).toMatchObject({ blocked: false, edges: [] });
	expect(
		await t.fail(routes.removeBlock, { ref: "gs-3", blockerRef: "gs-2" }),
	).toMatchObject({ status: 404, code: "not_found" });
});

test("links: add and remove", async () => {
	expect(
		await t.ok(routes.addLink, { ref: "gs-2", otherRef: "gs-3" }),
	).toMatchObject({ edges: [{ kind: "relates_to", other: "gs-3" }] });
	expect(
		await t.ok(routes.removeLink, { ref: "gs-3", otherRef: "gs-2" }),
	).toMatchObject({ edges: [] });
	expect(
		await t.fail(routes.removeLink, { ref: "gs-3", otherRef: "gs-2" }),
	).toMatchObject({ status: 404, code: "not_found" });
});

test("ready on an unknown ticket is not_found", async () => {
	expect(await t.fail(routes.readyTickets, { ref: "gs-9" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
});
