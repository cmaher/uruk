import { MAX_TICKET_PAGE, routes } from "@uruk/contract";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;

beforeEach(async () => {
	t = testApp();
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	await t.ok(routes.createProject, {}, { body: { key: "ur" } });
	for (let i = 1; i <= 5; i++) {
		await t.ok(
			routes.createTicket,
			{},
			{
				body: {
					project: i <= 3 ? "gs" : "ur",
					title: `t${i}`,
					priority: i % 5,
				},
			},
		);
	}
	await t.ok(
		routes.updateTicket,
		{ ref: "gs-2" },
		{ body: { status: "closed" } },
	);
});

const ids = (page: { tickets: { id: string }[] }) =>
	page.tickets.map((x) => x.id);

test("q filters with the query language", async () => {
	expect(
		ids(await t.ok(routes.queryTickets, {}, { query: { q: "project:gs" } })),
	).toEqual(["gs-1", "gs-3"]);
	expect(
		ids(
			await t.ok(
				routes.queryTickets,
				{},
				{
					query: { q: "status:all -project:ur sort:-title" },
				},
			),
		),
	).toEqual(["gs-3", "gs-2", "gs-1"]);
	expect(
		ids(await t.ok(routes.queryTickets, {}, { query: { q: "t4" } })),
	).toEqual(["ur-1"]);
});

test("limit and offset page through the matches", async () => {
	const page = (offset: number) =>
		t.ok(
			routes.queryTickets,
			{},
			{
				query: {
					q: "status:all sort:title",
					limit: "2",
					offset: String(offset),
				},
			},
		);
	expect(await page(0)).toMatchObject({ total: 5 });
	expect(ids(await page(0))).toEqual(["gs-1", "gs-2"]);
	expect(ids(await page(2))).toEqual(["gs-3", "ur-1"]);
	expect(ids(await page(4))).toEqual(["ur-2"]);
	expect(await page(6)).toEqual({ tickets: [], total: 5 });
});

test("without q: open and in-progress tickets, default page", async () => {
	const page = await t.ok(routes.queryTickets);
	expect(page.total).toBe(4);
	expect(ids(page).sort()).toEqual(["gs-1", "gs-3", "ur-1", "ur-2"]);
});

test("/api/tickets/query is never read as a ticket ref", async () => {
	expect(await t.ok(routes.getTicket, { ref: "gs-1" })).toMatchObject({
		id: "gs-1",
	});
	const res = await t.request("/api/tickets/query");
	expect(res.status).toBe(200);
	expect(await res.json()).toMatchObject({ data: { total: 4 } });
});

test("listTickets keeps its array response and old filters", async () => {
	const list = await t.ok(routes.listTickets, {}, { query: { project: "gs" } });
	expect(list.map((x) => x.id)).toEqual(["gs-1", "gs-3"]);
	for (const query of <Record<string, string>[]>[
		{ q: "is:ready" },
		{ limit: "1" },
		{ offset: "0" },
	]) {
		expect(await t.fail(routes.listTickets, {}, { query })).toMatchObject({
			code: "invalid_argument",
		});
	}
});

test("a query that does not parse is invalid_argument with its span", async () => {
	const err = await t.fail(
		routes.queryTickets,
		{},
		{ query: { q: "prio:<9" } },
	);
	expect(err).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(err.message).toMatch(/\(at \d+-\d+\)/);
});

test("limit is capped, offset non-negative, and old filters are not accepted", async () => {
	for (const query of <Record<string, string>[]>[
		{ limit: String(MAX_TICKET_PAGE + 1) },
		{ limit: "0" },
		{ offset: "-1" },
		{ q: "is:ready", project: "gs" },
		{ status: "open" },
	]) {
		expect(await t.fail(routes.queryTickets, {}, { query })).toMatchObject({
			status: 400,
			code: "invalid_argument",
		});
	}
	const all = await t.ok(
		routes.queryTickets,
		{},
		{
			query: { q: "status:all", limit: String(MAX_TICKET_PAGE) },
		},
	);
	expect(all.tickets).toHaveLength(5);
});

test("unknown refs in q are not_found", async () => {
	expect(
		await t.fail(routes.queryTickets, {}, { query: { q: "project:zz" } }),
	).toMatchObject({ status: 404, code: "not_found" });
});
