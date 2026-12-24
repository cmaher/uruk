import { describe, expect, test } from "vitest";
import { errorCode, testClock, testManagers } from "./testing.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	m.projects.add({ key: "ur" });
	const make = (title: string, project = "gs") =>
		m.tickets.create({ project, title }).id;
	return { ...m, make, clock };
}

const ids = (items: { id: string }[]) => items.map((i) => i.id);

describe("add and order", () => {
	test("appends, and places first / before / after", () => {
		const { queues, make } = setup();
		const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((t) => make(t));
		queues.add("main", [a as string, b as string]);
		queues.add("main", [c as string], { first: true });
		expect(ids(queues.list("main"))).toEqual([c, a, b]);
		queues.add("main", [d as string], { before: b as string });
		queues.add("main", [e as string], { after: c as string });
		expect(ids(queues.list("main"))).toEqual([c, e, a, d, b]);
		expect(queues.list("main").map((i) => i.position)).toEqual([1, 2, 3, 4, 5]);
	});

	test("several refs keep their order at every place", () => {
		const { queues, make } = setup();
		const [a, b, x, y, z, p, q, r, s] = "abxyzpqrs"
			.split("")
			.map((t) => make(t));
		queues.add("main", [a as string, b as string]);
		queues.add("main", [x as string, y as string], { before: b as string });
		queues.add("main", [z as string, p as string], { after: a as string });
		queues.add("main", [q as string, r as string, s as string], {
			first: true,
		});
		expect(ids(queues.list("main"))).toEqual([q, r, s, a, z, p, x, y, b]);
	});

	test("first on an empty queue just adds", () => {
		const { queues, make } = setup();
		const a = make("a");
		queues.add("main", [a], { first: true });
		expect(ids(queues.list("main"))).toEqual([a]);
	});

	test("a duplicate conflicts with its position; nothing is added", () => {
		const { queues, make } = setup();
		const [a, b, c] = ["a", "b", "c"].map((t) => make(t)) as string[];
		queues.add("main", [a as string, b as string]);
		expect(
			errorCode(() => queues.add("main", [c as string, b as string])),
		).toBe("conflict");
		expect(() => queues.add("main", [b as string])).toThrow(
			`${b} is already in queue main at position 2; use move`,
		);
		expect(
			errorCode(() => queues.add("main", [c as string, c as string])),
		).toBe("conflict");
		expect(ids(queues.list("main"))).toEqual([a, b]);
	});

	test("closed, unknown and badly named are refused", () => {
		const { queues, tickets, make } = setup();
		const a = make("a");
		const done = make("done");
		tickets.update(done, { status: "closed" });
		expect(errorCode(() => queues.add("main", [done]))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => queues.add("main", [a, "gs-999"]))).toBe(
			"not_found",
		);
		expect(queues.list("main")).toEqual([]);
		for (const name of ["Main", "-x", "", "a_b", "x".repeat(33)]) {
			expect(errorCode(() => queues.add(name, [a]))).toBe("invalid_argument");
			expect(errorCode(() => queues.list(name))).toBe("invalid_argument");
		}
		queues.add("x".repeat(32), [a]);
	});
});

describe("review fixes", () => {
	test("adding no tickets is invalid_argument and mails nobody", () => {
		const m = setup();
		const s = m.sessions.register({
			harness: "claude",
			harnessSessionId: "o",
			host: "h",
			pid: 1,
			cwd: "/w",
		});
		m.queues.bind(s.id, "work");
		expect(errorCode(() => m.queues.add("work", []))).toBe("invalid_argument");
		expect(m.messages.pending(s.id)).toEqual([]);
	});

	test("names lists a queue whose items are all closed, with 0 items", () => {
		const { queues, tickets, make } = setup();
		const a = make("a");
		queues.add("main", [a]);
		tickets.update(a, { status: "closed" });
		expect(queues.names()).toEqual([{ name: "main", items: 0 }]);
	});

	test("moving an item next to itself is invalid_argument; first on the first is a no-op", () => {
		const { queues, make } = setup();
		const [a, b] = [make("a"), make("b")] as string[];
		queues.add("main", [a as string, b as string]);
		for (const place of [{ before: a as string }, { after: a as string }]) {
			expect(errorCode(() => queues.move("main", a as string, place))).toBe(
				"invalid_argument",
			);
		}
		expect(() =>
			queues.move("main", a as string, { after: a as string }),
		).toThrow("cannot move an item next to itself");
		queues.move("main", a as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([a, b]);
	});

	test("the mail names current IDs, not the refs as typed", () => {
		const m = setup();
		const s = m.sessions.register({
			harness: "claude",
			harnessSessionId: "o",
			host: "h",
			pid: 1,
			cwd: "/w",
		});
		m.queues.bind(s.id, "work");
		const old = m.make("t");
		const moved = m.tickets.move(old, "ur").moved[0];
		const current = m.tickets.get(old).id;
		expect(current).not.toBe(old);
		void moved;
		m.queues.add("work", [old]);
		expect(m.messages.pending(s.id)[0]?.body).toBe(
			`${current} added to your queue work by human`,
		);
	});
});

describe("remove and move", () => {
	test("remove, and not_found when not queued", () => {
		const { queues, make } = setup();
		const [a, b] = [make("a"), make("b")] as string[];
		queues.add("main", [a as string]);
		expect(errorCode(() => queues.remove("main", [b as string]))).toBe(
			"not_found",
		);
		expect(
			errorCode(() => queues.remove("main", [a as string, b as string])),
		).toBe("not_found");
		expect(ids(queues.list("main"))).toEqual([a]);
		queues.remove("main", [a as string]);
		expect(queues.list("main")).toEqual([]);
		expect(queues.names()).toEqual([]);
	});

	test("move to first, before, after; both ends must be queued", () => {
		const { queues, make } = setup();
		const [a, b, c, out] = ["a", "b", "c", "out"].map((t) =>
			make(t),
		) as string[];
		queues.add("main", [a as string, b as string, c as string]);
		queues.move("main", c as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([c, a, b]);
		queues.move("main", c as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([c, a, b]);
		queues.move("main", c as string, { after: a as string });
		expect(ids(queues.list("main"))).toEqual([a, c, b]);
		queues.move("main", b as string, { before: a as string });
		expect(ids(queues.list("main"))).toEqual([b, a, c]);
		expect(
			errorCode(() => queues.move("main", out as string, { first: true })),
		).toBe("not_found");
		expect(
			errorCode(() =>
				queues.move("main", a as string, { after: out as string }),
			),
		).toBe("not_found");
	});

	test("first skips hidden closed items at the front", () => {
		const { queues, tickets, make } = setup();
		const [a, b, c] = ["a", "b", "c"].map((t) => make(t)) as string[];
		queues.add("main", [a as string, b as string, c as string]);
		tickets.update(a as string, { status: "closed" });
		queues.move("main", c as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([c, b]);
		tickets.update(a as string, { status: "open" });
		expect(ids(queues.list("main"))).toEqual([a, c, b]);
	});
});

describe("visibility and scope", () => {
	test("closed tickets hide, show with all, and reappear in place on reopen", () => {
		const { queues, tickets, make } = setup();
		const [a, b, c] = ["a", "b", "c"].map((t) => make(t)) as string[];
		queues.add("main", [a as string, b as string, c as string]);
		tickets.update(b as string, { status: "closed" });
		expect(ids(queues.list("main"))).toEqual([a, c]);
		expect(ids(queues.list("main", { all: true }))).toEqual([a, b, c]);
		expect(queues.names()).toEqual([{ name: "main", items: 2 }]);
		tickets.update(b as string, { status: "open" });
		expect(ids(queues.list("main"))).toEqual([a, b, c]);
	});

	test("deleting a ticket removes its items", () => {
		const { queues, db, make } = setup();
		const a = make("a");
		queues.add("main", [a]);
		db.prepare("DELETE FROM ticket").run();
		expect(queues.list("main", { all: true })).toEqual([]);
	});

	test("tickets from two projects in one queue; queues are independent", () => {
		const { queues, make } = setup();
		const a = make("a");
		const u = make("u", "ur");
		queues.add("main", [a, u]);
		queues.add("other", [u]);
		expect(queues.list("main").map((i) => i.project)).toEqual(["gs", "ur"]);
		expect(ids(queues.list("other"))).toEqual([u]);
		queues.remove("other", [u]);
		expect(ids(queues.list("main"))).toEqual([a, u]);
		queues.add("other", [a]);
		expect(queues.names()).toEqual([
			{ name: "main", items: 2 },
			{ name: "other", items: 1 },
		]);
	});
});

describe("next and counts", () => {
	const counts = (over: Partial<Record<string, number>> = {}) => ({
		ready: 0,
		blocked: 0,
		in_progress: 0,
		in_review: 0,
		stale: 0,
		to_verify: 0,
		...over,
	});

	test("first item with ready work wins; leaves only, in ready order", () => {
		const { queues, tickets, graph, make } = setup();
		const epic = make("epic");
		const sub = tickets.create({
			project: "gs",
			title: "sub",
			parent: epic,
		}).id;
		const deep = tickets.create({
			project: "gs",
			title: "deep",
			parent: sub,
		}).id;
		const low = tickets.create({
			project: "gs",
			title: "low",
			parent: epic,
			priority: 3,
		}).id;
		const urgent = tickets.create({
			project: "gs",
			title: "urgent",
			parent: epic,
			priority: 0,
		}).id;
		const waiting = tickets.create({
			project: "gs",
			title: "w",
			parent: epic,
		}).id;
		graph.addBlock(waiting, low);
		const later = make("later");
		queues.add("main", [epic, later]);
		const next = queues.next("main");
		expect(next.item?.id).toBe(epic);
		expect(ids(next.ready)).toEqual([urgent, deep, low]);
		expect(next.skipped).toEqual([]);
		expect(queues.list("main")[0]?.counts).toEqual(
			counts({ ready: 3, blocked: 1 }),
		);
	});

	test("items without ready work are skipped with counts", () => {
		const { queues, tickets, graph, make, sessions } = setup();
		const sid = sessions.register({
			harness: "claude",
			harnessSessionId: "w",
			host: "h",
			pid: 1,
			cwd: "/w",
		}).id;
		const blockedEpic = make("blocked epic");
		const blocker = make("blocker");
		const b1 = tickets.create({
			project: "gs",
			title: "b1",
			parent: blockedEpic,
		}).id;
		graph.addBlock(b1, blocker);
		const working = make("working");
		const w1 = tickets.create({
			project: "gs",
			title: "w1",
			parent: working,
		}).id;
		const w2 = tickets.create({
			project: "gs",
			title: "w2",
			parent: working,
		}).id;
		const w3 = tickets.create({
			project: "gs",
			title: "w3",
			parent: working,
		}).id;
		tickets.update(w1, { status: "in_progress", sessionId: sid });
		tickets.update(w2, { status: "to_verify" });
		tickets.update(w3, { status: "in_review" });
		const verify = make("verify");
		tickets.update(verify, { status: "to_verify" });
		const target = make("target");
		queues.add("main", [blockedEpic, working, verify, target]);
		const next = queues.next("main");
		expect(next.item?.id).toBe(target);
		expect(ids(next.ready)).toEqual([target]);
		expect(next.skipped.map((s) => [s.id, s.counts])).toEqual([
			[blockedEpic, counts({ blocked: 1 })],
			[working, counts({ in_progress: 1, to_verify: 1, in_review: 1 })],
			[verify, counts({ to_verify: 1 })],
		]);
	});

	test("a claimed open leaf counts as in_progress, a stale in_progress as stale", () => {
		const { queues, tickets, sessions, make } = setup();
		const epic = make("epic");
		const a = tickets.create({ project: "gs", title: "a", parent: epic }).id;
		const s = sessions.register({
			harness: "claude",
			harnessSessionId: "s",
			host: "h",
			pid: 1,
			cwd: "/w",
		});
		tickets.claim(a, s.id);
		queues.add("main", [epic]);
		const held = tickets.get(a);
		expect(held.claim).not.toBeNull();
		const next = queues.next("main");
		expect(next.item).toBeNull();
		expect(next.skipped[0]?.counts).toEqual(counts({ in_progress: 1 }));
	});

	test("an unclaimed in_progress leaf counts as stale", () => {
		const { queues, tickets, make } = setup();
		const epic = make("epic");
		const a = tickets.create({ project: "gs", title: "a", parent: epic }).id;
		tickets.update(a, { status: "in_progress" });
		queues.add("main", [epic]);
		expect(queues.next("main").skipped[0]?.counts).toEqual(
			counts({ stale: 1 }),
		);
		expect(queues.list("main")[0]?.counts).toEqual(counts({ stale: 1 }));
	});

	test("a stale claim on an open leaf still counts as held", () => {
		const { queues, tickets, sessions, make, clock } = setup();
		const epic = make("epic");
		const a = tickets.create({ project: "gs", title: "a", parent: epic }).id;
		const s = sessions.register({
			harness: "claude",
			harnessSessionId: "s",
			host: "h",
			pid: 1,
			cwd: "/w",
		});
		tickets.claim(a, s.id);
		clock.advance(31);
		expect(tickets.get(a).claim?.stale).toBe(true);
		queues.add("main", [epic]);
		const next = queues.next("main");
		expect(next.item).toBeNull();
		expect(next.ready).toEqual([]);
		expect(next.skipped[0]?.counts).toEqual(counts({ in_progress: 1 }));
	});

	test("an open item with everything closed below is skipped with zero counts", () => {
		const { queues, tickets, make } = setup();
		const epic = make("epic");
		const kid = tickets.create({
			project: "gs",
			title: "kid",
			parent: epic,
		}).id;
		tickets.update(kid, { status: "closed" });
		queues.add("main", [epic]);
		const next = queues.next("main");
		expect(next.item).toBeNull();
		expect(next.ready).toEqual([]);
		expect(next.skipped).toEqual([
			{ id: epic, title: "epic", status: "open", counts: counts() },
		]);
	});

	test("nothing ready: item null; closed items are ignored; empty queue", () => {
		const { queues, tickets, make } = setup();
		expect(queues.next("main")).toEqual({
			queue: "main",
			item: null,
			ready: [],
			skipped: [],
		});
		const a = make("a");
		const b = make("b");
		tickets.update(a, { status: "in_progress" });
		queues.add("main", [a, b]);
		tickets.update(b, { status: "closed" });
		const next = queues.next("main");
		expect(next.item).toBeNull();
		expect(ids(next.skipped)).toEqual([a]);
	});
});

describe("session queues", () => {
	const session = (m: ReturnType<typeof setup>, id: string) =>
		m.sessions.register({
			harness: "claude",
			harnessSessionId: id,
			host: "h",
			pid: 1,
			cwd: "/w",
		});

	test("bind, unbind, and the queue shows on the session", () => {
		const m = setup();
		const s = session(m, "a");
		expect(s.queue).toBeNull();
		expect(m.queues.bind(s.id, "work").queue).toBe("work");
		expect(m.sessions.get(s.id).queue).toBe("work");
		expect(m.queues.bind(s.id, null).queue).toBeNull();
		expect(errorCode(() => m.queues.bind(s.id, "Bad"))).toBe(
			"invalid_argument",
		);
		m.sessions.end(s.id);
		expect(errorCode(() => m.queues.bind(s.id, "work"))).toBe("not_found");
	});

	test("a session name resolves to its bound queue", () => {
		const m = setup();
		const s = session(m, "a");
		const t = m.make("t");
		expect(errorCode(() => m.queues.resolveQueue(s.name))).toBe(
			"invalid_argument",
		);
		expect(() => m.queues.resolveQueue(s.name)).toThrow(
			`session ${s.name} has no queue`,
		);
		m.queues.bind(s.id, "work");
		expect(m.queues.resolveQueue(s.name)).toBe("work");
		expect(m.queues.resolveQueue("work")).toBe("work");
		m.queues.add(s.name, [t]);
		expect(ids(m.queues.list("work"))).toEqual([t]);
		expect(ids(m.queues.list(s.name))).toEqual([t]);
		expect(m.queues.next(s.name).queue).toBe("work");
		expect(errorCode(() => m.queues.resolveQueue("claude@h#99"))).toBe(
			"not_found",
		);
		m.sessions.end(s.id);
		expect(errorCode(() => m.queues.resolveQueue(s.name))).toBe("not_found");
	});

	test("a session name of another harness is not found", () => {
		const m = setup();
		session(m, "a");
		expect(errorCode(() => m.queues.resolveQueue("codex@h#1"))).toBe(
			"not_found",
		);
	});

	test("a stale bound session still resolves and is mailed", () => {
		const m = setup();
		const s = session(m, "a");
		m.queues.bind(s.id, "work");
		m.clock.advance(31);
		expect(m.sessions.get(s.id).stale).toBe(true);
		expect(m.queues.resolveQueue(s.name)).toBe("work");
		const t = m.make("t");
		m.queues.add("work", [t]);
		expect(m.messages.pending(s.id)).toHaveLength(1);
	});

	test("add mails bound sessions except the adder; ended ones are not mailed", () => {
		const m = setup();
		const owner = session(m, "owner");
		const other = session(m, "other");
		const gone = session(m, "gone");
		for (const s of [owner, other, gone]) m.queues.bind(s.id, "work");
		m.sessions.end(gone.id);
		const [a, b, c] = ["a", "b", "c"].map((t) => m.make(t)) as string[];

		m.queues.add("work", [a as string]);
		expect(m.messages.pending(owner.id).map((x) => x.body)).toEqual([
			`${a} added to your queue work by human`,
		]);
		expect(m.messages.pending(other.id)).toHaveLength(1);

		m.queues.add("work", [b as string, c as string], undefined, {
			by: other.id,
		});
		const mail = m.messages.pending(owner.id);
		expect(mail[1]?.body).toBe(
			`${b}, ${c} added to your queue work by ${other.name}`,
		);
		expect(mail[1]?.from).toBe(other.name);
		expect(m.messages.pending(other.id)).toHaveLength(1);
		expect(m.messages.pending(gone.id)).toEqual([]);
	});

	test("a failed add mails nobody", () => {
		const m = setup();
		const owner = session(m, "owner");
		m.queues.bind(owner.id, "work");
		expect(errorCode(() => m.queues.add("work", ["gs-99"]))).toBe("not_found");
		expect(m.messages.pending(owner.id)).toEqual([]);
	});
});
