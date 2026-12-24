import { describe, expect, test } from "vitest";
import { testClock, testManagers } from "../testing.js";

const HOST = "laptop";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	m.tickets.create({ project: "gs", title: "t" });
	const ticket = m.tickets.resolve("gs-1");
	const rex = (id: string, block: string | null = "b1", host = HOST) =>
		m.sessions.register({
			harness: "claude",
			harnessSessionId: id,
			host,
			pid: 77,
			cwd: "/w",
			rexBlock: block,
			rexServer: block === null ? null : "srv",
		});
	/** A session that ended its turn `minutes` ago. */
	const idle = (id: string, minutes = 5, block: string | null = "b1") => {
		const s = rex(id, block);
		m.sessions.turnEnd(s.id);
		clock.advance(minutes);
		return s.id;
	};
	const mail = (to: number, host: string | undefined = HOST) =>
		m.messages.sendWaking({ toSession: to, body: "hi" }, host).wake;
	return { ...m, clock, rex, idle, ticket, mail };
}

describe("waking idle sessions", () => {
	test("register stores the Rex pane; re-register updates it", () => {
		const { rex, sessions } = setup();
		const s = rex("a");
		expect([s.rex_block, s.rex_server]).toEqual(["b1", "srv"]);
		rex("a", null);
		expect(sessions.get(s.id).rex_block).toBeNull();
	});

	test("registering a pane clears it from older sessions on that host only", () => {
		const { rex, sessions } = setup();
		const old = rex("old").id;
		const otherHost = m2(rex);
		const fresh = rex("new").id;
		expect(sessions.get(old).rex_block).toBeNull();
		expect(sessions.get(old).rex_server).toBeNull();
		expect(sessions.get(fresh).rex_block).toBe("b1");
		expect(sessions.get(otherHost).rex_block).toBe("b1");
	});

	test("wakeable only 5 minutes after its turn ended", () => {
		const { rex, mail, clock, sessions } = setup();
		const a = rex("a").id;
		sessions.turnEnd(a);
		clock.advance(4);
		expect(mail(a)).toEqual([]);
		clock.advance(1);
		expect(mail(a)).toEqual([
			{
				session: a,
				name: "claude@laptop#1",
				host: HOST,
				pid: 77,
				rex_block: "b1",
				rex_server: "srv",
			},
		]);
	});

	test("no turn end (mid-turn or on a dialog) is never woken, however idle", () => {
		const { rex, mail, clock } = setup();
		const a = rex("a").id;
		clock.advance(24 * 60);
		expect(mail(a)).toEqual([]);
	});

	test("re-registering after a turn ended (resume or new harness process) is a new turn: not wakeable", () => {
		const { rex, mail, clock, sessions } = setup();
		const a = rex("a").id;
		sessions.turnEnd(a);
		clock.advance(6);
		rex("a");
		expect(mail(a)).toEqual([]);
	});

	test("a beat after the turn ended means a new turn: not wakeable", () => {
		const { idle, mail, clock, sessions } = setup();
		const a = idle("a", 10);
		sessions.heartbeat(a);
		clock.advance(60);
		expect(mail(a)).toEqual([]);
	});

	test("no Rex pane, other host, ended, or not asked: nobody wakes and nothing is marked", () => {
		const { idle, mail, sessions, messages, clock } = setup();
		const plain = idle("p", 0, null);
		const a = idle("a", 0);
		clock.advance(6);
		expect(mail(plain)).toEqual([]);
		expect(mail(a, "desk")).toEqual([]);
		expect(messages.sendWaking({ toSession: a, body: "x" }).wake).toEqual([]);
		// none of those used up the wake
		expect(mail(a)).toHaveLength(1);
		clock.advance(60);
		sessions.turnEnd(a);
		clock.advance(6);
		sessions.end(a);
		expect(sessions.takeWakeable([a], HOST)).toEqual([]);
	});

	test("woken at most once per 10 minutes", () => {
		const { idle, mail, clock, sessions } = setup();
		const a = idle("a");
		expect(mail(a)).toHaveLength(1);
		// a second send right after wakes nothing
		expect(mail(a)).toEqual([]);
		// its turn ends again, 5 minutes on: still inside the 10-minute throttle
		sessions.turnEnd(a);
		clock.advance(5);
		expect(mail(a)).toEqual([]);
		clock.advance(5);
		expect(mail(a)).toHaveLength(1);
	});

	test("ticket mail wakes the holder; unheld wakes nobody", () => {
		const { idle, claims, messages, clock, ticket } = setup();
		const a = idle("a");
		expect(
			messages.sendWaking({ toTicket: ticket, body: "x" }, HOST).wake,
		).toEqual([]);
		claims.claim(ticket, a);
		clock.advance(0);
		expect(
			messages
				.sendWaking({ toTicket: ticket, body: "x" }, HOST)
				.wake.map((w) => w.session),
		).toEqual([a]);
	});

	test("queue add returns the bound sessions to wake only when asked", () => {
		const { idle, queues, sessions } = setup();
		const a = idle("a");
		queues.bind(a, "work");
		expect(queues.add("work", ["gs-1"]).wake).toEqual([]);
		queues.remove("work", ["gs-1"]);
		expect(
			queues
				.add("work", ["gs-1"], undefined, { wakeHost: HOST })
				.wake.map((w) => w.session),
		).toEqual([a]);
		expect(sessions.get(a).queue).toBe("work");
	});
});

/** A session on another host with the same pane name. */
function m2(
	rex: (id: string, block?: string | null, host?: string) => { id: number },
) {
	return rex("far", "b1", "desk").id;
}
