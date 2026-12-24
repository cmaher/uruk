import { describe, expect, test } from "vitest";
import { errorCode, testClock, testManagers, testSession } from "../testing.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs", name: "GS" });
	m.repos.add("gs", { name: "app" });
	m.tickets.create({ project: "gs", title: "t" });
	const register = (id = "s1", pid = 100) => testSession(m, id, pid);
	return { ...m, clock, register };
}

function claimCount(m: ReturnType<typeof setup>): number {
	return (
		m.db.prepare("SELECT count(*) AS n FROM ticket_claim").get() as {
			n: number;
		}
	).n;
}

describe("AgentSessionManager", () => {
	test("register creates a named session", () => {
		const { sessions } = setup();
		const s = sessions.register({
			harness: "codex",
			harnessSessionId: "abc",
			host: "desk",
			pid: 42,
			cwd: "/src/app",
			repo: { project: "gs", name: "app" },
			branch: "main",
		});
		expect(s).toEqual({
			id: 1,
			name: "codex@desk#1",
			queue: null,
			rex_block: null,
			rex_server: null,
			harness: "codex",
			harness_session_id: "abc",
			host: "desk",
			pid: 42,
			cwd: "/src/app",
			project: "gs",
			repo: "app",
			branch: "main",
			started_at: "2026-01-01T00:00:00.000Z",
			last_seen_at: "2026-01-01T00:00:00.000Z",
			ended_at: null,
			stale: false,
			workers: [],
		});
	});

	test("re-registering refreshes the existing session", () => {
		const { sessions, clock, register } = setup();
		const first = register();
		clock.advance(5);
		const again = sessions.register({
			harness: "claude",
			harnessSessionId: "s1",
			host: "laptop",
			pid: 200,
			cwd: "/other",
			branch: "feat",
		});
		expect(again).toMatchObject({
			id: first.id,
			pid: 200,
			cwd: "/other",
			branch: "feat",
			started_at: first.started_at,
			last_seen_at: "2026-01-01T00:05:00.000Z",
		});
		expect(register("s1", 300).id).toBe(first.id);
		expect(register("s2").id).not.toBe(first.id);
	});

	test("register rejects bad input", () => {
		const { sessions } = setup();
		const base = {
			harness: "claude",
			harnessSessionId: "x",
			host: "laptop",
			pid: 1,
			cwd: "/w",
		};
		const code = (over: object) =>
			errorCode(() => sessions.register({ ...base, ...over }));
		expect(code({ harness: "vim" })).toBe("invalid_argument");
		expect(code({ host: " " })).toBe("invalid_argument");
		expect(code({ host: "h".repeat(254) })).toBe("invalid_argument");
		expect(
			sessions.register({ ...base, host: "h".repeat(253) }).host,
		).toHaveLength(253);
		expect(code({ pid: 0 })).toBe("invalid_argument");
		expect(code({ repo: { project: "gs", name: "nope" } })).toBe(
			"invalid_argument",
		);
		expect(code({ repo: { project: "zz", name: "app" } })).toBe("not_found");
	});

	test("heartbeat refreshes last_seen and reports revival from stale", () => {
		const { sessions, clock, register } = setup();
		const s = register();
		clock.advance(30);
		expect(sessions.get(s.id).stale).toBe(false);
		expect(sessions.heartbeat(s.id)).toEqual({ revived: false });
		clock.advance(31);
		expect(sessions.get(s.id).stale).toBe(true);
		expect(sessions.heartbeat(s.id)).toEqual({ revived: true });
		expect(sessions.get(s.id)).toMatchObject({
			stale: false,
			last_seen_at: "2026-01-01T01:01:00.000Z",
		});
	});

	test("end releases claims with an activity; ended sessions are not_found", () => {
		const m = setup();
		const s = m.register();
		m.tickets.claim("gs-1", s.id);
		const ended = m.sessions.end(s.id);
		expect(ended.ended_at).toBe("2026-01-01T00:00:00.000Z");
		expect(claimCount(m)).toBe(0);
		expect(m.tickets.get("gs-1").claim).toBeNull();
		expect(m.activities.list("gs-1").at(-1)).toMatchObject({
			author: "claude@laptop#1",
			message: "released by claude@laptop#1 (session ended)",
		});
		expect(errorCode(() => m.sessions.heartbeat(s.id))).toBe("not_found");
		expect(errorCode(() => m.sessions.end(s.id))).toBe("not_found");
		expect(errorCode(() => m.sessions.heartbeat(99))).toBe("not_found");
		expect(m.register().ended_at).toBeNull();
	});

	test("list hides ended sessions, and stale ones unless asked", () => {
		const { sessions, clock, register } = setup();
		const a = register("a");
		clock.advance(40);
		const b = register("b");
		const c = register("c");
		sessions.end(c.id);
		const ids = (includeStale?: boolean) =>
			sessions.list({ includeStale }).map((s) => s.id);
		expect(ids()).toEqual([b.id]);
		expect(ids(true)).toEqual([a.id, b.id]);
		expect(sessions.list({ includeStale: true, host: "laptop" })).toHaveLength(
			2,
		);
		expect(sessions.list({ includeStale: true, host: "other" })).toEqual([]);
	});

	test("register prunes sessions ended or unseen for a day, with their claims", () => {
		const m = setup();
		const idle = m.register("idle");
		const done = m.register("done");
		m.tickets.claim("gs-1", idle.id);
		m.sessions.end(done.id);
		m.clock.advance(24 * 60 - 1);
		const keep = m.register("keep");
		expect(m.sessions.get(done.id).ended_at).not.toBeNull();
		expect(m.sessions.list({ includeStale: true }).map((s) => s.id)).toEqual([
			idle.id,
			keep.id,
		]);
		m.clock.advance(2);
		m.register("keep");
		expect(errorCode(() => m.sessions.get(idle.id))).toBe("not_found");
		expect(errorCode(() => m.sessions.get(done.id))).toBe("not_found");
		expect(claimCount(m)).toBe(0);
		expect(m.activities.list("gs-1").at(-1)?.message).toBe(
			"released by claude@laptop#1 (session pruned)",
		);
	});

	test("a pruned session's id is never reissued", () => {
		const { sessions, clock, register } = setup();
		const a = register("a");
		const top = register("top");
		sessions.end(top.id);
		clock.advance(24 * 60 + 1);
		sessions.heartbeat(a.id);
		const next = register("next");
		expect(errorCode(() => sessions.get(top.id))).toBe("not_found");
		expect(next.id).toBeGreaterThan(top.id);
		expect(next.name).not.toBe(top.name);
	});

	test("workers: live ones are listed on the session; end and prune delete them", () => {
		const { sessions, workers, register, clock, db } = setup();
		const a = register("a");
		workers.start(a.id);
		workers.start(a.id);
		workers.end(a.id, "w1");
		expect(sessions.get(a.id).workers.map((w) => w.name)).toEqual(["w2"]);
		expect(sessions.list()[0]?.workers.map((w) => w.name)).toEqual(["w2"]);
		const count = () =>
			(
				db.prepare("SELECT count(*) AS n FROM agent_worker").get() as {
					n: number;
				}
			).n;
		expect(count()).toBe(2);
		sessions.end(a.id);
		expect(count()).toBe(2);
		expect(sessions.get(a.id).workers).toEqual([]);
		const b = register("b");
		workers.start(b.id);
		clock.advance(25 * 60);
		register("c");
		expect(count()).toBe(0);
	});
});
