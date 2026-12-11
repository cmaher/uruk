import { type ChangeEvent, routes } from "@uruk/contract";
import { testClock } from "@uruk/core";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;
let clock: ReturnType<typeof testClock>;
let events: ChangeEvent[];

async function register(harnessSessionId: string, pid = 100) {
	return t.ok(
		routes.registerSession,
		{},
		{
			body: {
				harness: "claude",
				harness_session_id: harnessSessionId,
				host: "mini",
				pid,
				cwd: "/w",
			},
		},
	);
}

beforeEach(async () => {
	clock = testClock();
	t = testApp(clock);
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	const epic = await t.ok(
		routes.createTicket,
		{},
		{ body: { project: "gs", title: "epic" } },
	);
	await t.ok(
		routes.createTicket,
		{},
		{ body: { project: "gs", title: "child", parent: epic.id } },
	);
	events = [];
	t.hub.subscribe((e) => events.push(e));
});

test("register, list, by-pid and end", async () => {
	const a = await register("a", 7);
	expect(a).toMatchObject({
		id: 1,
		name: "claude@mini#1",
		host: "mini",
		pid: 7,
		project: null,
		ended_at: null,
		stale: false,
		claims: [],
	});
	await register("b", 8);
	const listed = await t.ok(
		routes.listSessions,
		{},
		{ query: { all: "true" } },
	);
	expect(listed.map((s) => s.name)).toEqual(["claude@mini#1", "claude@mini#2"]);
	expect(
		await t.ok(routes.listSessions, {}, { query: { host: "other" } }),
	).toEqual([]);
	expect(
		(await t.ok(routes.sessionByPid, {}, { query: { host: "mini", pid: "7" } }))
			?.id,
	).toBe(1);
	expect(
		await t.ok(routes.sessionByPid, {}, { query: { host: "mini", pid: "9" } }),
	).toBeNull();

	const ended = await t.ok(routes.endSession, { id: "1" });
	expect(ended.ended_at).not.toBeNull();
	expect(
		(await t.ok(routes.listSessions, {}, { query: {} })).map((s) => s.id),
	).toEqual([2]);
});

test("session routes validate input and map errors", async () => {
	expect(
		await t.fail(
			routes.registerSession,
			{},
			{
				body: {
					harness: "vim",
					harness_session_id: "a",
					host: "h",
					pid: 1,
					cwd: "/",
				},
			},
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(
		await t.fail(routes.sessionByPid, {}, { query: { host: "mini" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(await t.fail(routes.heartbeatSession, { id: "x" })).toMatchObject({
		status: 400,
		code: "invalid_argument",
	});
	expect(await t.fail(routes.endSession, { id: "99" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
});

test("claim and release emit ticket events with ancestors; conflicts name the holder", async () => {
	const a = await register("a");
	const b = await register("b");
	const claimed = await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: a.id } },
	);
	expect(claimed.claim?.name).toBe("claude@mini#1");
	expect(events).toEqual([{ kind: "ticket", ids: ["gs-2", "gs-1"] }]);

	const conflict = await t.fail(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: b.id } },
	);
	expect(conflict).toMatchObject({ status: 409, code: "conflict" });
	expect(conflict.message).toBe(
		"gs-2 is held by claude@mini#1, last seen 0m ago; use --force to take it over",
	);
	expect(
		await t.fail(
			routes.releaseTicket,
			{ ref: "gs-2" },
			{ body: { session_id: b.id } },
		),
	).toMatchObject({ code: "conflict" });
	expect(events).toHaveLength(1);

	const forced = await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: b.id, force: true } },
	);
	expect(forced.claim?.session).toBe(b.id);
	const released = await t.ok(
		routes.releaseTicket,
		{ ref: "gs-2" },
		{ body: { session_id: b.id } },
	);
	expect(released.released).toBe(true);
	expect(released.ticket.claim).toBeNull();
	expect(events).toHaveLength(3);

	// Releasing an unheld ticket changes nothing and publishes nothing.
	expect(
		await t.ok(
			routes.releaseTicket,
			{ ref: "gs-2" },
			{ body: { session_id: b.id } },
		),
	).toMatchObject({ released: false, ticket: { id: "gs-2", claim: null } });
	expect(events).toHaveLength(3);
	expect(
		(await t.ok(routes.getTicket, { ref: "gs-2" })).activities.map(
			(a) => a.message,
		),
	).toEqual([
		"claimed by claude@mini#1",
		"taken over from claude@mini#1 by claude@mini#2",
		"released by claude@mini#2",
	]);
	expect(
		await t.fail(
			routes.claimTicket,
			{ ref: "gs-2" },
			{ body: { session_id: "1" } },
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});

test("update with session_id claims on in_progress and releases on close", async () => {
	const a = await register("a");
	const started = await t.ok(
		routes.updateTicket,
		{ ref: "gs-2" },
		{ body: { status: "in_progress", session_id: a.id } },
	);
	expect(started.claim?.session).toBe(a.id);
	const plain = await t.ok(
		routes.updateTicket,
		{ ref: "gs-1" },
		{ body: { status: "in_progress" } },
	);
	expect(plain.claim).toBeNull();
	const closed = await t.ok(
		routes.updateTicket,
		{ ref: "gs-2" },
		{ body: { status: "closed", session_id: a.id } },
	);
	expect(closed.claim).toBeNull();
});

test("heartbeat returns claims; end releases them with events", async () => {
	const a = await register("a");
	await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: a.id } },
	);
	events.length = 0;
	expect(await t.ok(routes.heartbeatSession, { id: String(a.id) })).toEqual({
		revived: false,
		claims: [{ id: "gs-2", title: "child", status: "open" }],
		messages: [],
		more: 0,
	});
	expect(events).toEqual([]);
	const listed = await t.ok(routes.listSessions, {}, { query: {} });
	expect(listed[0]?.claims.map((c) => c.id)).toEqual(["gs-2"]);

	await t.ok(routes.endSession, { id: String(a.id) });
	expect(events).toEqual([{ kind: "ticket", ids: ["gs-2", "gs-1"] }]);
	expect((await t.ok(routes.getTicket, { ref: "gs-2" })).claim).toBeNull();
});

test("a heartbeat that revives a stale session emits its tickets", async () => {
	const a = await register("a");
	await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: a.id } },
	);
	clock.advance(31);
	expect((await t.ok(routes.getTicket, { ref: "gs-2" })).claim?.stale).toBe(
		true,
	);
	events.length = 0;
	expect(
		(await t.ok(routes.heartbeatSession, { id: String(a.id) })).revived,
	).toBe(true);
	expect(events).toEqual([{ kind: "ticket", ids: ["gs-2", "gs-1"] }]);
});

test("register publishes claims released by pruning", async () => {
	const a = await register("a");
	await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: a.id } },
	);
	clock.advance(25 * 60);
	events.length = 0;
	await register("b");
	expect(events).toEqual([{ kind: "ticket", ids: ["gs-2", "gs-1"] }]);
	expect((await t.ok(routes.getTicket, { ref: "gs-2" })).claim).toBeNull();
});

test("mail to a session, a ticket's holder and from a human; heartbeats deliver it within caps", async () => {
	const a = await register("a");
	const b = await register("b");
	const sent = await t.ok(
		routes.sendMessage,
		{},
		{ body: { from_session_id: a.id, to: "claude@mini#2", body: "hi b" } },
	);
	expect(sent).toMatchObject({
		from: "claude@mini#1",
		to_session: "claude@mini#2",
		to_ticket: null,
		body: "hi b",
		read_at: null,
	});
	// Ticket mail waits for a holder; human mail has no sender.
	await t.ok(routes.sendMessage, {}, { body: { to: "gs-2", body: "re 2" } });
	await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: b.id } },
	);
	for (const n of [1, 2, 3]) {
		await t.ok(
			routes.sendMessage,
			{},
			{ body: { to: "claude@mini#2", body: `n${n}` } },
		);
	}
	expect(
		(await t.ok(routes.sessionInbox, { id: "2" }, { query: {} })).map(
			(msg) => msg.body,
		),
	).toEqual(["hi b", "re 2", "n1", "n2", "n3"]);
	events.length = 0;
	const beat = await t.ok(routes.heartbeatSession, { id: "2" });
	expect(beat.messages).toEqual([
		{ from: "claude@mini#1", ticket: null, body: "hi b" },
		{ from: null, ticket: "gs-2", body: "re 2" },
		{ from: null, ticket: null, body: "n1" },
	]);
	expect(beat.more).toBe(2);
	expect(events).toEqual([]);
	expect(
		(await t.ok(routes.sessionInbox, { id: "2" }, { query: {} })).map(
			(msg) => msg.body,
		),
	).toEqual(["n2", "n3"]);
	const all = await t.ok(
		routes.sessionInbox,
		{ id: "2" },
		{ query: { all: "true" } },
	);
	expect(all).toHaveLength(5);
	expect(all[0]).toMatchObject({ read_by: "claude@mini#2" });
	expect(await t.ok(routes.sessionInbox, { id: "1" }, { query: {} })).toEqual(
		[],
	);
});

test("mail errors: ended, unknown or misnamed sessions, unknown and closed tickets", async () => {
	const a = await register("a");
	await t.ok(routes.endSession, { id: String(a.id) });
	const send = (to: string, body = "x") =>
		t.fail(routes.sendMessage, {}, { body: { to, body } });
	expect(await send("claude@mini#1")).toMatchObject({
		status: 404,
		message: "session claude@mini#1 has ended",
	});
	expect(await send("codex@mini#1")).toMatchObject({
		status: 404,
		message: "session codex@mini#1 not found",
	});
	expect(await send("claude@mini#9")).toMatchObject({ status: 404 });
	expect(await send("claude@mini")).toMatchObject({
		status: 400,
		code: "invalid_argument",
	});
	expect(await send("gs-99")).toMatchObject({ status: 404 });
	await t.ok(
		routes.updateTicket,
		{ ref: "gs-2" },
		{ body: { status: "closed" } },
	);
	expect(await send("gs-2")).toMatchObject({ status: 409, code: "conflict" });
	expect(await send("gs-1", "")).toMatchObject({ status: 400 });
	expect(
		await t.fail(routes.sessionInbox, { id: "x" }, { query: {} }),
	).toMatchObject({ status: 400 });
	expect(
		await t.fail(routes.sessionInbox, { id: "9" }, { query: {} }),
	).toMatchObject({ status: 404 });
});

test("streams: in-flight epics with derived states and mermaid, idle sessions, project filter", async () => {
	const a = await register("a");
	const b = await register("b");
	expect(await t.ok(routes.listStreams, {}, { query: {} })).toEqual({
		streams: [],
		idle: [a, b],
	});
	await t.ok(
		routes.claimTicket,
		{ ref: "gs-2" },
		{ body: { session_id: a.id } },
	);
	const reply = await t.ok(
		routes.listStreams,
		{},
		{ query: { project: "gs" } },
	);
	// Sessions outside the project's repos are not its idle sessions.
	expect(reply.idle).toEqual([]);
	expect(
		(await t.ok(routes.listStreams, {}, { query: {} })).idle.map((s) => s.name),
	).toEqual([b.name]);
	expect(reply.streams).toHaveLength(1);
	const [stream] = reply.streams;
	expect(stream?.root).toBe("gs-1");
	expect(
		stream?.nodes.map((n) => [n.id, n.state, n.claim?.name ?? null]),
	).toEqual([
		["gs-1", "ready", null],
		["gs-2", "ready", a.name],
	]);
	expect(stream?.edges).toEqual([]);
	expect(stream?.mermaid).toContain(`t_gs_2["gs-2 child · claude@mini#35;1"]`);

	expect(
		await t.fail(routes.listStreams, {}, { query: { project: "nope" } }),
	).toMatchObject({ status: 404, code: "not_found" });
	expect(
		await t.fail(routes.listStreams, {}, { query: { project: "Bad Key" } }),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});
