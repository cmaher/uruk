import { routes } from "@uruk/contract";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;

async function create(title: string, extra: Record<string, unknown> = {}) {
	return t.ok(
		routes.createTicket,
		{},
		{ body: { project: "gs", title, ...extra } },
	);
}

beforeEach(async () => {
	t = testApp();
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	await t.ok(routes.createProject, {}, { body: { key: "ur" } });
});

test("create returns the ticket detail", async () => {
	const ticket = await create("First", { type: "epic", priority: 1 });
	expect(ticket).toMatchObject({
		id: "gs-1",
		type: "task",
		priority: 1,
		meta: {},
		edges: [],
		activities: [],
	});
});

test("create rejects an unknown project and a bad priority", async () => {
	expect(
		await t.fail(
			routes.createTicket,
			{},
			{ body: { project: "zz", title: "x" } },
		),
	).toMatchObject({ status: 404, code: "not_found" });
	expect(
		await t.fail(
			routes.createTicket,
			{},
			{
				body: { project: "gs", title: "x", priority: 9 },
			},
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});

test("list filters by comma-separated projects, status and all", async () => {
	await create("a");
	await t.ok(routes.createTicket, {}, { body: { project: "ur", title: "b" } });
	const closed = await create("c");
	await t.ok(
		routes.updateTicket,
		{ ref: closed.id },
		{ body: { status: "closed" } },
	);

	const ids = async (query: Record<string, string>) =>
		(await t.ok(routes.listTickets, {}, { query })).map((x) => x.id).sort();
	expect(await ids({})).toEqual(["gs-1", "ur-1"]);
	expect(await ids({ project: "gs,ur", all: "true" })).toEqual([
		"gs-1",
		"gs-2",
		"ur-1",
	]);
	expect(await ids({ project: "gs", status: "closed" })).toEqual(["gs-2"]);
	expect(
		await t.fail(routes.listTickets, {}, { query: { status: "bogus" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});

test("get and update, including not_found and the open-children conflict", async () => {
	const parent = await create("parent");
	await create("child", { parent: parent.id });
	expect(await t.ok(routes.getTicket, { ref: "gs-1" })).toMatchObject({
		children_total: 1,
	});
	expect(await t.fail(routes.getTicket, { ref: "gs-99" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
	expect(
		await t.fail(
			routes.updateTicket,
			{ ref: "gs-1" },
			{
				body: { status: "closed" },
			},
		),
	).toMatchObject({ status: 409, code: "conflict" });
	expect(
		await t.ok(
			routes.updateTicket,
			{ ref: "gs-1" },
			{
				body: { status: "closed", force: true, title: "done" },
			},
		),
	).toMatchObject({ status: "closed", title: "done" });
});

test("move re-keys the subtree and old IDs keep resolving", async () => {
	const parent = await create("parent");
	await create("child", { parent: parent.id });
	expect(
		await t.ok(routes.moveTicket, { ref: "gs-1" }, { body: { project: "ur" } }),
	).toEqual({
		moved: [
			{ from: "gs-1", to: "ur-1" },
			{ from: "gs-2", to: "ur-2" },
		],
	});
	expect(await t.ok(routes.getTicket, { ref: "gs-2" })).toMatchObject({
		id: "ur-2",
		parent: "ur-1",
	});
	expect(
		await t.fail(
			routes.moveTicket,
			{ ref: "ur-1" },
			{ body: { project: "ur" } },
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});

test("rank places a ticket before a sibling", async () => {
	await create("a");
	await create("b");
	await t.ok(routes.rankTicket, { ref: "gs-2" }, { body: { before: "gs-1" } });
	const list = await t.ok(routes.listTickets, {}, { query: { project: "gs" } });
	expect(list.map((x) => x.id)).toEqual(["gs-2", "gs-1"]);
	expect(
		await t.fail(
			routes.rankTicket,
			{ ref: "gs-2" },
			{
				body: { before: "gs-1", after: "gs-1" },
			},
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});
