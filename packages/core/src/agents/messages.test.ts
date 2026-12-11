import { describe, expect, test, vi } from "vitest";
import { errorCode, testClock, testManagers } from "../testing.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	m.tickets.create({ project: "gs", title: "t" });
	const session = (id: string) =>
		m.sessions.register({
			harness: "claude",
			harnessSessionId: id,
			host: "mini",
			pid: 1,
			cwd: "/w",
		}).id;
	const ticket = m.tickets.resolve("gs-1");
	const bodies = (list: { body: string }[]) => list.map((x) => x.body);
	return { ...m, clock, session, ticket, bodies };
}

describe("MessageManager", () => {
	test("send to a session shows names and lands in its pending mail", () => {
		const { messages, session } = setup();
		const a = session("a");
		const b = session("b");
		expect(messages.send({ from: a, toSession: b, body: "hi" })).toEqual({
			id: 1,
			from: "claude@mini#1",
			to_session: "claude@mini#2",
			to_ticket: null,
			body: "hi",
			created_at: "2026-01-01T00:00:00.000Z",
			read_at: null,
			read_by: null,
		});
		expect(messages.pending(b).map((x) => x.id)).toEqual([1]);
		expect(messages.pending(a)).toEqual([]);
	});

	test("send rejects bad input and ended recipients; stale is fine", () => {
		const { messages, sessions, session, ticket, clock } = setup();
		const a = session("a");
		const b = session("b");
		expect(errorCode(() => messages.send({ toSession: a, body: " " }))).toBe(
			"invalid_argument",
		);
		expect(
			errorCode(() => messages.send({ toSession: a, body: "x".repeat(2049) })),
		).toBe("invalid_argument");
		expect(errorCode(() => messages.send({ body: "x" }))).toBe(
			"invalid_argument",
		);
		expect(
			errorCode(() =>
				messages.send({ toSession: a, toTicket: ticket, body: "x" }),
			),
		).toBe("invalid_argument");
		expect(errorCode(() => messages.send({ toTicket: 999, body: "x" }))).toBe(
			"not_found",
		);
		sessions.end(b);
		expect(errorCode(() => messages.send({ toSession: b, body: "x" }))).toBe(
			"not_found",
		);
		clock.advance(40);
		expect(messages.send({ toSession: a, body: "x" }).to_session).toBe(
			"claude@mini#1",
		);
	});

	test("ticket mail goes to whoever holds the ticket at take time; unheld waits", () => {
		const { messages, tickets, session, ticket, bodies } = setup();
		const a = session("a");
		const b = session("b");
		messages.send({ from: a, toTicket: ticket, body: "for the holder" });
		expect(messages.pending(a)).toEqual([]);
		expect(messages.take(b)).toEqual({ messages: [], more: 0 });
		tickets.claim("gs-1", a);
		tickets.release("gs-1", a);
		tickets.claim("gs-1", b);
		expect(messages.pending(a)).toEqual([]);
		const taken = messages.take(b);
		expect(bodies(taken.messages)).toEqual(["for the holder"]);
		expect(taken.messages[0]?.to_ticket).toBe("gs-1");
		expect(taken.messages[0]?.read_by).toBe("claude@mini#2");
		expect(messages.pending(b)).toEqual([]);
	});

	test("take caps count and bytes, marks taken mail read and counts the rest", () => {
		const { messages, session, clock, bodies } = setup();
		const a = session("a");
		for (const body of ["1", "2", "3", "4"])
			messages.send({ toSession: a, body });
		clock.advance(1);
		const first = messages.take(a);
		expect(bodies(first.messages)).toEqual(["1", "2", "3"]);
		expect(first.more).toBe(1);
		expect(first.messages[0]?.read_at).toBe("2026-01-01T00:01:00.000Z");
		expect(messages.take(a)).toMatchObject({ more: 0 });
		expect(messages.take(a)).toEqual({ messages: [], more: 0 });

		messages.send({ toSession: a, body: "x".repeat(1500) });
		messages.send({ toSession: a, body: "y".repeat(1000) });
		const big = messages.take(a);
		expect(big.messages.map((x) => x.body.length)).toEqual([1500]);
		expect(big.more).toBe(1);
		// The first pending message is always taken, even past maxBytes.
		const small = messages.take(a, { maxBytes: 10 });
		expect(small.messages.map((x) => x.body.length)).toEqual([1000]);
		expect(small.more).toBe(0);
	});

	test("inbox shows pending mail, or with all the history", () => {
		const { messages, tickets, session, ticket, bodies } = setup();
		const a = session("a");
		const b = session("b");
		messages.send({ toSession: a, body: "direct" });
		messages.send({ toTicket: ticket, body: "ticket, read" });
		messages.send({ toSession: b, body: "not mine" });
		tickets.claim("gs-1", a);
		messages.take(a);
		messages.send({ toTicket: ticket, body: "ticket, pending" });
		expect(bodies(messages.inbox(a))).toEqual(["ticket, pending"]);
		expect(bodies(messages.inbox(a, { all: true }))).toEqual([
			"direct",
			"ticket, read",
			"ticket, pending",
		]);
	});

	test("read mail is pruned on send a week after it was read, not sent", () => {
		const { messages, session, clock, bodies } = setup();
		const a = session("a");
		const all = () => bodies(messages.inbox(a, { all: true }));
		messages.send({ toSession: a, body: "old" });
		messages.send({ toSession: a, body: "unread" });
		clock.advance(3 * 24 * 60);
		messages.take(a, { maxCount: 1 });
		// Just past a week after it was sent: still kept.
		clock.advance(4 * 24 * 60 + 1);
		messages.send({ toSession: a, body: "after a week sent" });
		expect(all()).toContain("old");
		// Exactly a week after it was read: still kept.
		clock.advance(3 * 24 * 60 - 1);
		messages.send({ toSession: a, body: "boundary" });
		expect(all()).toContain("old");
		clock.advance(1);
		messages.send({ toSession: a, body: "new" });
		expect(all()).toEqual(["unread", "after a week sent", "boundary", "new"]);
	});

	test("deleting a ticket deletes its mail", () => {
		const { messages, ticket, db } = setup();
		messages.send({ toTicket: ticket, body: "x" });
		db.prepare("DELETE FROM ticket WHERE id = ?").run(ticket);
		expect(db.prepare("SELECT COUNT(*) AS n FROM agent_message").get()).toEqual(
			{ n: 0 },
		);
	});

	test("send to a closed ticket is a conflict", () => {
		const { messages, tickets, ticket } = setup();
		tickets.update("gs-1", { status: "closed" });
		expect(() => messages.send({ toTicket: ticket, body: "x" })).toThrow(
			"gs-1 is closed",
		);
		expect(
			errorCode(() => messages.send({ toTicket: ticket, body: "x" })),
		).toBe("conflict");
	});

	test("take counts a maxCount below 1 as 1", () => {
		const { messages, session, bodies } = setup();
		const a = session("a");
		for (const body of ["1", "2", "3", "4"])
			messages.send({ toSession: a, body });
		expect(bodies(messages.take(a, { maxCount: 0 }).messages)).toEqual(["1"]);
		expect(bodies(messages.take(a, { maxCount: -1 }).messages)).toEqual(["2"]);
		expect(bodies(messages.take(a, { maxCount: 1.9 }).messages)).toEqual(["3"]);
	});

	test("the schema requires exactly one recipient", () => {
		const { db, session, ticket } = setup();
		const a = session("a");
		const insert = db.prepare(
			"INSERT INTO agent_message (to_session_id, to_ticket_id, body, created_at) VALUES (?, ?, 'x', 'x')",
		);
		expect(() => insert.run(null, null)).toThrow(/CHECK/);
		expect(() => insert.run(a, ticket)).toThrow(/CHECK/);
		insert.run(a, null);
		insert.run(null, ticket);
	});

	test("a pruned session's mail goes with it; sender becomes null", () => {
		const { messages, sessions, session, clock, db } = setup();
		const a = session("a");
		const b = session("b");
		messages.send({ from: a, toSession: b, body: "to b" });
		messages.send({ from: b, toSession: a, body: "to a" });
		clock.advance(23 * 60);
		sessions.heartbeat(a);
		clock.advance(2 * 60);
		session("c");
		expect(
			db
				.prepare("SELECT from_session_id, to_session_id FROM agent_message")
				.all(),
		).toEqual([{ from_session_id: null, to_session_id: a }]);
	});

	test("a claim takeover tells the old holder", () => {
		const { messages, tickets, session, clock, bodies } = setup();
		const a = session("a");
		const b = session("b");
		tickets.claim("gs-1", a);
		tickets.claim("gs-1", b, { force: true });
		expect(bodies(messages.pending(a))).toEqual([
			"your claim on gs-1 was taken by claude@mini#2",
		]);
		expect(messages.pending(a)[0]?.from).toBe("claude@mini#2");
		clock.advance(40);
		session("a");
		tickets.claim("gs-1", a);
		expect(bodies(messages.pending(b))).toEqual([
			"your claim on gs-1 was taken by claude@mini#1",
		]);
	});
	test("pruning a session that read ticket mail nulls read_by", () => {
		const { messages, tickets, sessions, session, ticket, clock, db } = setup();
		const a = session("a");
		const b = session("b");
		messages.send({ toTicket: ticket, body: "x" });
		tickets.claim("gs-1", a);
		messages.take(a);
		clock.advance(23 * 60);
		sessions.heartbeat(b);
		clock.advance(2 * 60);
		session("c");
		expect(() => sessions.get(a)).toThrow();
		expect(
			db.prepare("SELECT read_at, read_by_session_id FROM agent_message").all(),
		).toEqual([
			{ read_at: "2026-01-01T00:00:00.000Z", read_by_session_id: null },
		]);
	});

	test("a takeover whose notice fails leaves the claim, activity and mail as they were", () => {
		const { messages, tickets, activities, session } = setup();
		const a = session("a");
		const b = session("b");
		tickets.claim("gs-1", a);
		const before = activities.list("gs-1").length;
		const send = vi.spyOn(messages, "send").mockImplementation(() => {
			throw new Error("boom");
		});
		expect(() => tickets.claim("gs-1", b, { force: true })).toThrow("boom");
		send.mockRestore();
		expect(tickets.get("gs-1").claim?.session).toBe(a);
		expect(activities.list("gs-1")).toHaveLength(before);
		expect(messages.pending(a)).toEqual([]);
	});
});
