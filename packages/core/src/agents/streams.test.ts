import { describe, expect, test } from "vitest";
import { errorCode, testClock, testManagers, testSession } from "../testing.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	const session = (id: string) => testSession(m, id).id;
	const create = (title: string, parent?: string) =>
		m.tickets.create({ project: "gs", title, parent }).id;
	return { ...m, clock, session, create };
}

/**
 * gs-1 epic: gs-2 closed, gs-3 in_progress (a), gs-4 blocked by gs-3,
 * gs-5 open, gs-6 sub-epic over gs-7 in_review, gs-8 blocked from outside.
 * gs-9 is idle (no stream); gs-10 in_progress unclaimed; gs-11 open but
 * claimed (b); gs-12 in_progress with a stale claim (c).
 */
function fixture() {
	const s = setup();
	const { tickets, graph, create, session, clock, sessions } = s;
	const a = session("a");
	const b = session("b");
	const c = session("c");
	create("epic");
	for (const title of ["closed", "working", "waits", "free"]) {
		create(title, "gs-1");
	}
	create("sub", "gs-1");
	create("review", "gs-6");
	create("outside-blocked", "gs-1");
	create("idle");
	create("unclaimed");
	create("claimed open");
	create("stale");
	tickets.update("gs-2", { status: "closed" });
	tickets.update("gs-3", { status: "in_progress", sessionId: a });
	graph.addBlock("gs-4", "gs-3");
	tickets.update("gs-7", { status: "in_review" });
	graph.addBlock("gs-8", "gs-9");
	tickets.update("gs-10", { status: "in_progress" });
	tickets.claim("gs-11", b);
	tickets.update("gs-12", { status: "in_progress", sessionId: c });
	clock.advance(40);
	sessions.heartbeat(a);
	sessions.heartbeat(b);
	return { ...s, a, b, c };
}

describe("StreamManager", () => {
	test("streams are parentless tickets with work in flight, whole subtree included", () => {
		const { streams } = fixture();
		const listed = streams.list().streams;
		expect(listed.map((s) => s.root)).toEqual([
			"gs-1",
			"gs-10",
			"gs-11",
			"gs-12",
		]);
		const epic = listed[0];
		expect(
			epic?.nodes.map((n) => [n.id, n.parent, n.state, n.claim?.name ?? null]),
		).toEqual([
			["gs-1", null, "ready", null],
			["gs-2", "gs-1", "done", null],
			["gs-3", "gs-1", "in_progress", "claude@laptop#1"],
			["gs-4", "gs-1", "blocked", null],
			["gs-5", "gs-1", "ready", null],
			["gs-6", "gs-1", "ready", null],
			["gs-7", "gs-6", "in_review", null],
			["gs-8", "gs-1", "blocked", null],
		]);
		// gs-9 → gs-8 leaves the subtree, so only gs-3 → gs-4 is drawn.
		expect(epic?.edges).toEqual([{ from: "gs-3", to: "gs-4" }]);
		expect(epic?.mermaid.split("\n")[0]).toBe("flowchart LR");
	});

	test("an epic whose only active work is a to_verify ticket is a stream", () => {
		const { streams, tickets, create } = setup();
		create("epic");
		create("checked", "gs-1");
		tickets.update("gs-2", { status: "to_verify" });
		const [stream] = streams.list().streams;
		expect(stream?.nodes.map((n) => [n.id, n.state])).toEqual([
			["gs-1", "ready"],
			["gs-2", "to_verify"],
		]);
		expect(stream?.mermaid).toContain("classDef to_verify");
	});

	test("one-node streams: unclaimed in_progress and stale claims are stale, a claimed open ticket is ready", () => {
		const { streams } = fixture();
		const states = streams
			.list()
			.streams.slice(1)
			.map((s) =>
				s.nodes.map((n) => [n.id, n.status, n.state, n.claim?.stale ?? null]),
			);
		expect(states).toEqual([
			[["gs-10", "in_progress", "stale", null]],
			[["gs-11", "open", "ready", false]],
			[["gs-12", "in_progress", "stale", true]],
		]);
	});

	test("closing the last active ticket ends a stream; a claim alone keeps one", () => {
		const { streams, tickets } = fixture();
		tickets.update("gs-10", { status: "closed" });
		tickets.update("gs-3", { status: "closed" });
		tickets.update("gs-7", { status: "closed" });
		expect(streams.list().streams.map((s) => s.root)).toEqual([
			"gs-11",
			"gs-12",
		]);
	});

	test("idle lists live sessions holding nothing", () => {
		const { streams, session, sessions, clock, a, b } = fixture();
		const d = session("d");
		// c holds gs-12 but is stale; stale sessions are never idle.
		expect(streams.list().idle.map((s) => s.id)).toEqual([d]);
		clock.advance(40);
		sessions.heartbeat(a);
		sessions.heartbeat(b);
		expect(streams.list().idle).toEqual([]);
	});

	test("archived projects are left out unless named; project filters streams and idle", () => {
		const { streams, projects, tickets, sessions, repos } = setup();
		projects.add({ key: "ur" });
		tickets.create({ project: "ur", title: "old" });
		tickets.update("ur-1", { status: "in_progress" });
		projects.update("ur", { archived: true });
		expect(streams.list().streams).toEqual([]);
		expect(streams.list({ project: "ur" }).streams.map((s) => s.root)).toEqual([
			"ur-1",
		]);
		expect(streams.list({ project: "gs" }).streams).toEqual([]);

		repos.add("gs", { name: "app" });
		sessions.register({
			harness: "claude",
			harnessSessionId: "x",
			host: "laptop",
			pid: 1,
			cwd: "/w/app",
			repo: { project: "gs", name: "app" },
		});
		expect(streams.list({ project: "gs" }).idle).toHaveLength(1);
		expect(streams.list({ project: "ur" }).idle).toEqual([]);
		expect(errorCode(() => streams.list({ project: "nope" }))).toBe(
			"not_found",
		);
	});
});
