import { type ChangeEvent, routes } from "@uruk/contract";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;
let events: ChangeEvent[];

beforeEach(async () => {
	t = testApp();
	events = [];
	t.hub.subscribe((e) => {
		if (e.kind === "queue") events.push(e);
	});
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
});

async function ticket(title: string): Promise<string> {
	const created = await t.ok(
		routes.createTicket,
		{},
		{ body: { project: "gs", title } },
	);
	return created.id;
}

const ids = (items: { id: string }[]) => items.map((i) => i.id);

test("queues: add, place, list, rank, next and remove, each mutation an event", async () => {
	const a = await ticket("a");
	const b = await ticket("b");
	const c = await ticket("c");
	const added = await t.ok(
		routes.addQueueItems,
		{ name: "main" },
		{ body: { tickets: [a, b] } },
	);
	expect(ids(added)).toEqual([a, b]);
	await t.ok(
		routes.addQueueItems,
		{ name: "main" },
		{ body: { tickets: [c], first: true } },
	);
	expect(ids(await t.ok(routes.listQueueItems, { name: "main" }))).toEqual([
		c,
		a,
		b,
	]);
	expect(await t.ok(routes.listQueues)).toEqual([{ name: "main", items: 3 }]);
	expect(
		ids(
			await t.ok(
				routes.rankQueueItem,
				{ name: "main", ref: c },
				{ body: { after: b } },
			),
		),
	).toEqual([a, b, c]);
	const next = await t.ok(routes.queueNext, { name: "main" });
	expect(next.item?.id).toBe(a);
	expect(ids(next.ready)).toEqual([a]);
	expect(
		ids(await t.ok(routes.removeQueueItem, { name: "main", ref: a })),
	).toEqual([b, c]);
	expect(events).toEqual([
		{ kind: "queue", ids: ["main"] },
		{ kind: "queue", ids: ["main"] },
		{ kind: "queue", ids: ["main"] },
		{ kind: "queue", ids: ["main"] },
	]);
});

test("closed tickets are hidden unless all is asked for", async () => {
	const a = await ticket("a");
	await t.ok(routes.addQueueItems, { name: "q" }, { body: { tickets: [a] } });
	await t.ok(routes.updateTicket, { ref: a }, { body: { status: "closed" } });
	expect(await t.ok(routes.listQueueItems, { name: "q" })).toEqual([]);
	expect(
		await t.ok(
			routes.listQueueItems,
			{ name: "q" },
			{ query: { all: "true" } },
		),
	).toHaveLength(1);
});

test("errors: conflict, not found, bad name, bad placement", async () => {
	const a = await ticket("a");
	await t.ok(
		routes.addQueueItems,
		{ name: "main" },
		{ body: { tickets: [a] } },
	);
	expect(
		(
			await t.fail(
				routes.addQueueItems,
				{ name: "main" },
				{ body: { tickets: [a] } },
			)
		).code,
	).toBe("conflict");
	expect(
		(await t.fail(routes.removeQueueItem, { name: "main", ref: "gs-99" })).code,
	).toBe("not_found");
	expect(
		(
			await t.fail(
				routes.addQueueItems,
				{ name: "Bad Name" },
				{ body: { tickets: [a] } },
			)
		).code,
	).toBe("invalid_argument");
	expect(
		(
			await t.fail(
				routes.addQueueItems,
				{ name: "x" },
				{ body: { tickets: [a], first: true, before: a } },
			)
		).status,
	).toBe(400);
	expect(
		(await t.fail(routes.rankQueueItem, { name: "main", ref: a }, { body: {} }))
			.status,
	).toBe(400);
	expect(events).toEqual([{ kind: "queue", ids: ["main"] }]);
});
