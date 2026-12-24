import { describe, expect, test } from "vitest";
import { testClock, testManagers } from "../testing.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	m.tickets.create({ project: "gs", title: "t" });
	const ticket = m.tickets.resolve("gs-1");
	const rex = (id: string, block: string | null = "b1") =>
		m.sessions.register({
			harness: "claude",
			harnessSessionId: id,
			host: "laptop",
			pid: 1,
			cwd: "/w",
			rexBlock: block,
			rexServer: block === null ? null : "srv",
		});
	const mail = (to: number) =>
		m.messages.sendWaking({ toSession: to, body: "hi" }).wake;
	return { ...m, clock, rex, ticket, mail };
}

describe("waking idle sessions", () => {
	test("register stores the Rex pane; re-register updates it", () => {
		const { rex, sessions } = setup();
		const s = rex("a");
		expect([s.rex_block, s.rex_server]).toEqual(["b1", "srv"]);
		rex("a", null);
		expect(sessions.get(s.id).rex_block).toBeNull();
	});

	test("wakeable only when idle 5 min, in Rex, once per 10 min and per beat", () => {
		const { rex, mail, clock, sessions } = setup();
		const a = rex("a").id;
		const plain = rex("p", null).id;
		clock.advance(4);
		expect(mail(a)).toEqual([]);
		clock.advance(1);
		expect(mail(plain)).toEqual([]);
		expect(mail(a)).toEqual([
			{
				session: a,
				name: "claude@laptop#1",
				host: "laptop",
				rex_block: "b1",
				rex_server: "srv",
			},
		]);
		// woken once: a second send right after, and one 9 minutes later, wake nothing
		expect(mail(a)).toEqual([]);
		clock.advance(9);
		expect(mail(a)).toEqual([]);
		// 10 minutes on, still not woken since it never beat
		clock.advance(2);
		expect(mail(a)).toEqual([]);
		// a beat, then idle again: wakeable
		sessions.heartbeat(a);
		clock.advance(5);
		expect(mail(a)).toHaveLength(1);
	});

	test("ended sessions never wake", () => {
		const { rex, sessions, clock } = setup();
		const a = rex("a").id;
		clock.advance(6);
		sessions.end(a);
		expect(sessions.takeWakeable([a])).toEqual([]);
	});

	test("ticket mail wakes the holder; unheld wakes nobody", () => {
		const { rex, claims, messages, clock, ticket } = setup();
		const a = rex("a").id;
		clock.advance(6);
		expect(messages.sendWaking({ toTicket: ticket, body: "x" }).wake).toEqual(
			[],
		);
		claims.claim(ticket, a);
		clock.advance(6);
		expect(
			messages
				.sendWaking({ toTicket: ticket, body: "x" })
				.wake.map((w) => w.session),
		).toEqual([a]);
	});

	test("queue add returns the bound sessions to wake", () => {
		const { rex, queues, clock } = setup();
		const a = rex("a").id;
		queues.bind(a, "work");
		clock.advance(6);
		expect(queues.add("work", ["gs-1"]).wake.map((w) => w.session)).toEqual([
			a,
		]);
	});
});
