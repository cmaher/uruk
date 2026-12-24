import { describe, expect, test } from "vitest";
import { errorCode, testClock, testManagers, testSession } from "../testing.js";
import { parseTicketQuery } from "../tickets/query.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	m.tickets.create({ project: "gs", title: "t" });
	m.tickets.create({ project: "gs", title: "u" });
	const session = testSession(m, "a").id;
	const notes = (ref = "gs-1") => m.activities.list(ref).map((a) => a.message);
	return { ...m, clock, session, notes };
}

const AGENT = "a1b2c3d4e5f6a7b8c";

describe("WorkerManager", () => {
	test("w<n> naming counts every worker ever, ended ones too", () => {
		const { workers, session } = setup();
		expect(workers.start(session).name).toBe("w1");
		expect(workers.start(session).name).toBe("w2");
		workers.end(session, "w2");
		expect(workers.start(session).name).toBe("w3");
		workers.start(session, { name: "w5" });
		expect(workers.start(session).name).toBe("w6");
	});

	test("start with a known agent id attaches to that row and un-ends it", () => {
		const { workers, session, clock } = setup();
		const made = workers.resolve(session, AGENT, { create: true });
		expect(made.name).toBe("w1");
		workers.end(session, AGENT);
		clock.advance(1);
		const started = workers.start(session, {
			harnessAgentId: AGENT,
			agentType: "Explore",
		});
		expect(started.id).toBe(made.id);
		expect(started.ended_at).toBeNull();
		expect(started.agent_type).toBe("Explore");
		expect(workers.list({ all: true })).toHaveLength(1);
	});

	test("start attaches an agent id to a same-named worker; clashes conflict", () => {
		const { workers, session } = setup();
		const a = workers.start(session, { name: "reviewer" });
		const b = workers.start(session, {
			name: "reviewer",
			harnessAgentId: AGENT,
		});
		expect(b.id).toBe(a.id);
		expect(b.harness_agent_id).toBe(AGENT);
		expect(
			errorCode(() =>
				workers.start(session, { name: "reviewer", harnessAgentId: "zzz" }),
			),
		).toBe("conflict");
		workers.start(session, { name: "other" });
		expect(
			errorCode(() =>
				workers.start(session, { name: "other", harnessAgentId: AGENT }),
			),
		).toBe("conflict");
		for (const name of ["Bad", "-x", "none", "quiet", "a".repeat(33)]) {
			expect(errorCode(() => workers.start(session, { name }))).toBe(
				"invalid_argument",
			);
		}
	});

	test("resolve by name, by agent id, and auto-create", () => {
		const { workers, session } = setup();
		const w = workers.start(session, { harnessAgentId: AGENT });
		expect(workers.resolve(session, "w1", { create: false }).id).toBe(w.id);
		expect(workers.resolve(session, AGENT, { create: false }).id).toBe(w.id);
		expect(
			errorCode(() => workers.resolve(session, "x", { create: false })),
		).toBe("not_found");
		const named = workers.resolve(session, "helper", { create: true });
		expect(named.name).toBe("helper");
		expect(named.harness_agent_id).toBeNull();
		const id2 = "a1dd99861de6639b0";
		const byId = workers.resolve(session, id2, { create: true });
		expect(byId.name).toBe("w3");
		expect(byId.harness_agent_id).toBe(id2);
		expect(
			errorCode(() => workers.resolve(session, "Reviewer_2", { create: true })),
		).toBe("invalid_argument");
		expect(
			errorCode(() => workers.resolve(session, "Weird Ref", { create: true })),
		).toBe("invalid_argument");
	});

	test("a worker ref resolves only within its own session", () => {
		const { workers, sessions, session } = setup();
		workers.start(session, { name: "mine" });
		const other = testSession({ sessions }, "b").id;
		expect(
			errorCode(() => workers.resolve(other, "mine", { create: false })),
		).toBe("not_found");
		expect(workers.start(other, { name: "mine" }).session_id).toBe(other);
	});

	test("beat updates worker and session and leaves mail pending", () => {
		const { workers, sessions, messages, session, clock } = setup();
		const w = workers.start(session);
		const other = testSession({ sessions }, "b").id;
		messages.send({ from: other, toSession: session, body: "hi" });
		clock.advance(5);
		const beat = workers.beat(session, "w1");
		expect(beat.last_seen_at).toBe(clock().toISOString());
		expect(beat.last_seen_at).not.toBe(w.last_seen_at);
		expect(sessions.get(session).last_seen_at).toBe(clock().toISOString());
		expect(messages.pending(session)).toHaveLength(1);
	});

	test("beat on an ended worker is a no-op; beat on an unknown ref starts it", () => {
		const { workers, sessions, session, clock } = setup();
		workers.start(session);
		workers.end(session, "w1");
		const endedAt = workers.resolve(session, "w1", { create: false });
		clock.advance(3);
		const late = workers.beat(session, "w1");
		expect(late.ended_at).toBe(endedAt.ended_at);
		expect(late.last_seen_at).toBe(endedAt.last_seen_at);
		expect(sessions.get(session).last_seen_at).not.toBe(clock().toISOString());
		expect(workers.beat(session, AGENT).name).toBe("w2");
	});

	test("end clears the worker from claims with an activity", () => {
		const { workers, tickets, session, notes } = setup();
		workers.start(session);
		tickets.claim("gs-1", session, { worker: "w1" });
		tickets.claim("gs-2", session, { worker: "w1" });
		workers.end(session, "w1");
		expect(tickets.get("gs-1").claim?.worker).toBeNull();
		expect(tickets.get("gs-1").claim?.session).toBe(session);
		expect(notes()).toContain("worker w1 stopped");
		expect(notes("gs-2")).toContain("worker w1 stopped");
		expect(workers.end(session, "w1").ended_at).not.toBeNull();
		expect(notes().filter((n) => n === "worker w1 stopped")).toHaveLength(1);
		expect(
			errorCode(() => tickets.claim("gs-1", session, { worker: "w1" })),
		).toBe("conflict");
	});

	test("quiet after 10 minutes; list filters", () => {
		const { workers, session, clock } = setup();
		workers.start(session);
		clock.advance(10);
		workers.start(session);
		expect(workers.list().map((w) => w.quiet)).toEqual([false, false]);
		clock.advance(1);
		expect(workers.list().map((w) => [w.name, w.quiet])).toEqual([
			["w1", true],
			["w2", false],
		]);
		expect(workers.list({ quiet: true }).map((w) => w.name)).toEqual(["w1"]);
		workers.end(session, "w1");
		expect(workers.list().map((w) => w.name)).toEqual(["w2"]);
		const all = workers.list({ all: true });
		expect(all.map((w) => [w.name, w.quiet])).toEqual([
			["w1", false],
			["w2", false],
		]);
		expect(all[0]?.session_name).toBe("claude@laptop#1");
		expect(workers.list({ sessionId: 99 })).toEqual([]);
	});

	test("a long hand-made name stays one worker named so across claim, start and beat", () => {
		const { workers, tickets, session } = setup();
		tickets.claim("gs-1", session, { worker: "securityreviewer" });
		workers.start(session, { name: "securityreviewer" });
		workers.beat(session, "securityreviewer");
		expect(workers.list().map((w) => w.name)).toEqual(["securityreviewer"]);
		expect(
			tickets.query(parseTicketQuery("worker:securityreviewer")).tickets,
		).toHaveLength(1);
		expect(
			errorCode(() => workers.start(session, { name: "a1dd99861de6639b0" })),
		).toBe("invalid_argument");
	});

	test("an orchestrator-made agent id attaches to the later SubagentStart", () => {
		const { workers, tickets, session } = setup();
		tickets.claim("gs-1", session, { worker: "a1dd99861de6639b0" });
		const started = workers.start(session, {
			harnessAgentId: "a1dd99861de6639b0",
			agentType: "Explore",
		});
		expect(started.name).toBe("w1");
		expect(workers.list()).toHaveLength(1);
		expect(tickets.get("gs-1").claim?.worker?.agent_type).toBe("Explore");
	});

	test("session end keeps worker numbering for a revived session", () => {
		const { workers, sessions, session } = setup();
		workers.start(session);
		sessions.end(session);
		testSession({ sessions }, "a");
		expect(workers.start(session).name).toBe("w2");
	});
});
