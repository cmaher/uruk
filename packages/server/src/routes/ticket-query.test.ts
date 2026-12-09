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

const ids = (tickets: { id: string }[]) => tickets.map((x) => x.id);

test("q filters with the query language", async () => {
	expect(
		ids(await t.ok(routes.listTickets, {}, { query: { q: "project:gs" } })),
	).toEqual(["gs-1", "gs-3"]);
	expect(
		ids(
			await t.ok(
				routes.listTickets,
				{},
				{
					query: { q: "status:all -project:ur sort:-title" },
				},
			),
		),
	).toEqual(["gs-3", "gs-2", "gs-1"]);
	expect(
		ids(await t.ok(routes.listTickets, {}, { query: { q: "t4" } })),
	).toEqual(["ur-1"]);
});

test("limit and offset page through the matches", async () => {
	const page = (offset: number) =>
		t.ok(
			routes.listTickets,
			{},
			{
				query: {
					q: "status:all sort:title",
					limit: "2",
					offset: String(offset),
				},
			},
		);
	expect(ids(await page(0))).toEqual(["gs-1", "gs-2"]);
	expect(ids(await page(2))).toEqual(["gs-3", "ur-1"]);
	expect(ids(await page(4))).toEqual(["ur-2"]);
	expect(await page(6)).toEqual([]);
	// Paging applies to the legacy parameters too.
	expect(
		ids(
			await t.ok(
				routes.listTickets,
				{},
				{ query: { project: "ur", limit: "1" } },
			),
		),
	).toEqual(["ur-2"]);
});

test("a query that does not parse is invalid_argument with its span", async () => {
	const err = await t.fail(routes.listTickets, {}, { query: { q: "prio:<9" } });
	expect(err).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(err.message).toMatch(/\(at \d+-\d+\)/);
});

test("limit is capped, offset non-negative, and q excludes legacy filters", async () => {
	for (const query of <Record<string, string>[]>[
		{ limit: String(MAX_TICKET_PAGE + 1) },
		{ limit: "0" },
		{ offset: "-1" },
		{ q: "is:ready", project: "gs" },
	]) {
		expect(await t.fail(routes.listTickets, {}, { query })).toMatchObject({
			status: 400,
			code: "invalid_argument",
		});
	}
	const all = await t.ok(
		routes.listTickets,
		{},
		{
			query: { q: "status:all", limit: String(MAX_TICKET_PAGE) },
		},
	);
	expect(all).toHaveLength(5);
});

test("unknown refs in q are not_found", async () => {
	expect(
		await t.fail(routes.listTickets, {}, { query: { q: "project:zz" } }),
	).toMatchObject({ status: 404, code: "not_found" });
});
