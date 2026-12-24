import { type ChangeEvent, routes } from "@uruk/contract";
import { testClock } from "@uruk/core";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;
let clock: ReturnType<typeof testClock>;
let events: ChangeEvent[];

beforeEach(async () => {
	clock = testClock();
	t = testApp(clock);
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
	expect(ids(added.items)).toEqual([a, b]);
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

async function session(id: string, pid: number) {
	return t.ok(
		routes.registerSession,
		{},
		{
			body: {
				harness: "claude",
				harness_session_id: id,
				host: "laptop",
				pid,
				cwd: "/w",
			},
		},
	);
}

test("session queues: bind, unbind, session-name targets and mail to the owner", async () => {
	const owner = await session("owner", 100);
	const sender = await session("sender", 101);
	expect(owner.queue).toBeNull();
	const bound = await t.ok(
		routes.bindSessionQueue,
		{ id: String(owner.id) },
		{ body: { queue: "work" } },
	);
	expect(bound.queue).toBe("work");
	expect(events).toEqual([{ kind: "queue", ids: ["work"] }]);

	const a = await ticket("a");
	const added = await t.ok(
		routes.addQueueItems,
		{ name: owner.name },
		{ body: { tickets: [a], session: sender.id } },
	);
	expect(ids(added.items)).toEqual([a]);
	expect(added.wake).toEqual([]);
	expect(ids(await t.ok(routes.listQueueItems, { name: "work" }))).toEqual([a]);
	expect(events.at(-1)).toEqual({ kind: "queue", ids: ["work"] });
	const inbox = await t.ok(routes.sessionInbox, { id: String(owner.id) });
	expect(inbox.map((m) => m.body)).toEqual([
		`${a} added to your queue work by ${sender.name}`,
	]);
	// The sender is not bound, so it gets nothing.
	expect(await t.ok(routes.sessionInbox, { id: String(sender.id) })).toEqual(
		[],
	);

	const unbound = await t.ok(
		routes.bindSessionQueue,
		{ id: String(owner.id) },
		{ body: { queue: null } },
	);
	expect(unbound.queue).toBeNull();
	expect(events.at(-1)).toEqual({ kind: "queue", ids: ["work"] });
	expect((await t.fail(routes.listQueueItems, { name: owner.name })).code).toBe(
		"invalid_argument",
	);
	expect(
		(await t.fail(routes.listQueueItems, { name: "claude@laptop#99" })).code,
	).toBe("not_found");
	expect(
		(
			await t.fail(
				routes.bindSessionQueue,
				{ id: String(owner.id) },
				{ body: { queue: "Bad Name" } },
			)
		).code,
	).toBe("invalid_argument");
});

test("addQueueItems returns the idle bound session to wake only when the request asks", async () => {
	const owner = await t.ok(
		routes.registerSession,
		{},
		{
			body: {
				harness: "claude",
				harness_session_id: "o",
				host: "laptop",
				pid: 55,
				cwd: "/w",
				rex_block: "block:2",
			},
		},
	);
	await t.ok(
		routes.bindSessionQueue,
		{ id: String(owner.id) },
		{ body: { queue: "work" } },
	);
	await t.ok(routes.turnEndSession, { id: String(owner.id) });
	clock.advance(6);
	const a = await ticket("a");
	const b = await ticket("b");
	const plain = await t.ok(
		routes.addQueueItems,
		{ name: "work" },
		{ body: { tickets: [a] } },
	);
	expect(plain.wake).toEqual([]);
	const asked = await t.ok(
		routes.addQueueItems,
		{ name: "work" },
		{ body: { tickets: [b], wake: { host: "laptop" } } },
	);
	expect(asked.wake).toEqual([
		{
			session: owner.id,
			name: owner.name,
			host: "laptop",
			pid: 55,
			rex_block: "block:2",
			rex_server: null,
		},
	]);
});
