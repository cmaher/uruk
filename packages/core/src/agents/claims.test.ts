import { describe, expect, test } from "vitest";
import { errorCode, testClock, testManagers, testSession } from "../testing.js";
import { parseTicketQuery } from "../tickets/query.js";

function setup() {
	const clock = testClock();
	const m = testManagers(clock);
	m.projects.add({ key: "gs" });
	m.tickets.create({ project: "gs", title: "t" });
	const session = (id: string) => testSession(m, id).id;
	const messages = () => m.activities.list("gs-1").map((a) => a.message);
	return { ...m, clock, session, messages };
}

describe("ClaimManager", () => {
	test("claim shows on ticket output and writes an activity", () => {
		const { tickets, session, messages } = setup();
		expect(tickets.get("gs-1").claim).toBeNull();
		const a = session("a");
		expect(tickets.claim("gs-1", a).claim).toEqual({
			session: a,
			name: "claude@laptop#1",
			harness: "claude",
			host: "laptop",
			last_seen_at: "2026-01-01T00:00:00.000Z",
			stale: false,
			worker: null,
		});
		expect(tickets.list({ all: true })[0]?.claim?.name).toBe("claude@laptop#1");
		expect(tickets.query(parseTicketQuery("")).tickets[0]?.claim?.session).toBe(
			a,
		);
		expect(messages()).toEqual(["claimed by claude@laptop#1"]);
	});

	test("held lists a session's tickets, or every claimed ticket", () => {
		const { tickets, claims, session } = setup();
		tickets.create({ project: "gs", title: "u" });
		const a = session("a");
		const b = session("b");
		expect(claims.held()).toEqual([]);
		tickets.claim("gs-1", a);
		tickets.claim("gs-2", b);
		expect(claims.held(a)).toEqual([
			{ id: "gs-1", title: "t", status: "open" },
		]);
		expect(claims.held().map((t) => t.id)).toEqual(["gs-1", "gs-2"]);
	});

	test("stale claims still match claimed: and holder:", () => {
		const { tickets, clock, session } = setup();
		tickets.claim("gs-1", session("a"));
		clock.advance(40);
		expect(tickets.get("gs-1").claim?.stale).toBe(true);
		for (const text of ["claimed:yes", "holder:claude", "holder:laptop"]) {
			expect(tickets.query(parseTicketQuery(text)).total).toBe(1);
		}
	});

	test("re-claiming by the holder is a no-op", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		tickets.claim("gs-1", a);
		tickets.claim("gs-1", a);
		expect(messages()).toEqual(["claimed by claude@laptop#1"]);
	});

	test("a live holder is a conflict unless forced", () => {
		const { tickets, clock, session, messages } = setup();
		const a = session("a");
		const b = session("b");
		tickets.claim("gs-1", a);
		clock.advance(12);
		expect(() => tickets.claim("gs-1", b)).toThrow(
			"gs-1 is held by claude@laptop#1, last seen 12m ago; use --force to take it over",
		);
		expect(errorCode(() => tickets.claim("gs-1", b))).toBe("conflict");
		expect(tickets.claim("gs-1", b, { force: true }).claim?.session).toBe(b);
		expect(messages()).toEqual([
			"claimed by claude@laptop#1",
			"taken over from claude@laptop#1 by claude@laptop#2",
		]);
	});

	test("a stale holder is taken over without force", () => {
		const { tickets, clock, session, messages } = setup();
		const a = session("a");
		tickets.claim("gs-1", a);
		clock.advance(31);
		expect(tickets.get("gs-1").claim?.stale).toBe(true);
		const b = session("b");
		expect(tickets.claim("gs-1", b).claim).toMatchObject({
			session: b,
			stale: false,
		});
		expect(messages().at(-1)).toBe(
			"taken over from claude@laptop#1 by claude@laptop#2",
		);
	});

	test("release by the holder; conflict for others; no-op when unheld", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		const b = session("b");
		expect(tickets.release("gs-1", a)).toBe(false);
		expect(tickets.get("gs-1").claim).toBeNull();
		expect(messages()).toEqual([]);
		tickets.claim("gs-1", a);
		expect(() => tickets.release("gs-1", b)).toThrow(
			/^gs-1 is held by claude@laptop#1, last seen 0m ago$/,
		);
		expect(tickets.release("gs-1", a)).toBe(true);
		expect(tickets.get("gs-1").claim).toBeNull();
		expect(messages()).toEqual([
			"claimed by claude@laptop#1",
			"released by claude@laptop#1",
		]);
	});

	test("ended or unknown sessions cannot claim", () => {
		const { tickets, sessions, session } = setup();
		const a = session("a");
		sessions.end(a);
		expect(errorCode(() => tickets.claim("gs-1", a))).toBe("not_found");
		expect(errorCode(() => tickets.claim("gs-1", 99))).toBe("not_found");
	});

	test("session end releases its claims", () => {
		const { tickets, sessions, session } = setup();
		const a = session("a");
		tickets.claim("gs-1", a);
		sessions.end(a);
		expect(tickets.get("gs-1").claim).toBeNull();
	});
});

describe("status-driven claiming", () => {
	test("in_progress with a session claims; in_review keeps; closed releases", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		tickets.update("gs-1", { status: "in_progress", sessionId: a });
		expect(tickets.get("gs-1").claim?.session).toBe(a);
		tickets.update("gs-1", { status: "in_review", sessionId: a });
		expect(tickets.get("gs-1").claim?.session).toBe(a);
		const closed = tickets.update("gs-1", { status: "closed", sessionId: a });
		expect(closed.claim).toBeNull();
		expect(messages()).toEqual([
			"claimed by claude@laptop#1",
			"released by claude@laptop#1",
		]);
	});

	test("to_verify releases the claim, from in_review too; back to in_progress claims again", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		tickets.update("gs-1", { status: "in_progress", sessionId: a });
		tickets.update("gs-1", { status: "in_review", sessionId: a });
		expect(tickets.get("gs-1").claim?.session).toBe(a);
		const done = tickets.update("gs-1", { status: "to_verify", sessionId: a });
		expect(done.claim).toBeNull();
		expect(done.status).toBe("to_verify");
		expect(messages().at(-1)).toBe("released by claude@laptop#1 (to_verify)");
		tickets.update("gs-1", { status: "in_progress", sessionId: a });
		expect(tickets.get("gs-1").claim?.session).toBe(a);
		tickets.update("gs-1", { status: "to_verify" });
		expect(messages().at(-1)).toBe(
			"claim of claude@laptop#1 released on to_verify",
		);
		tickets.update("gs-1", { status: "open" });
		expect(tickets.get("gs-1").status).toBe("open");
	});

	test("in_progress without a session claims nothing", () => {
		const { tickets } = setup();
		expect(tickets.update("gs-1", { status: "in_progress" }).claim).toBeNull();
	});

	test("moving back to open releases, naming holder and reopener", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		const b = session("b");
		tickets.update("gs-1", { status: "in_progress", sessionId: a });
		expect(tickets.update("gs-1", { status: "open" }).claim).toBeNull();
		expect(messages().at(-1)).toBe(
			"claim of claude@laptop#1 released on reopen",
		);
		tickets.update("gs-1", { status: "in_review" });
		tickets.claim("gs-1", a);
		tickets.update("gs-1", { status: "open", sessionId: b });
		expect(messages().at(-1)).toBe(
			"claim of claude@laptop#1 released on reopen by claude@laptop#2",
		);
		tickets.update("gs-1", { status: "in_progress", sessionId: a });
		tickets.update("gs-1", { status: "open", sessionId: a });
		expect(messages().at(-1)).toBe("released by claude@laptop#1");
	});

	test("an open ticket claimed without a status change keeps its claim on open", () => {
		const { tickets, session } = setup();
		const a = session("a");
		tickets.claim("gs-1", a);
		expect(tickets.update("gs-1", { status: "open" }).claim?.session).toBe(a);
	});

	test("closing without a session releases the holder", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		tickets.claim("gs-1", a);
		expect(tickets.update("gs-1", { status: "closed" }).claim).toBeNull();
		expect(messages().at(-1)).toBe(
			"claim of claude@laptop#1 released on close",
		);
	});

	test("a conflicting claim leaves the ticket unchanged; force takes it", () => {
		const { tickets, session } = setup();
		const a = session("a");
		const b = session("b");
		tickets.claim("gs-1", a);
		const update = {
			status: "in_progress",
			title: "new",
			sessionId: b,
		} as const;
		expect(errorCode(() => tickets.update("gs-1", update))).toBe("conflict");
		expect(tickets.get("gs-1")).toMatchObject({ status: "open", title: "t" });
		const forced = tickets.update("gs-1", { ...update, force: true });
		expect(forced).toMatchObject({ status: "in_progress", title: "new" });
		expect(forced.claim?.session).toBe(b);
	});

	test("deleting the ticket drops its claim", () => {
		const { tickets, projects, session, db } = setup();
		tickets.claim("gs-1", session("a"));
		projects.update("gs", { archived: true });
		projects.delete("gs");
		expect(db.prepare("SELECT count(*) AS n FROM ticket_claim").get()).toEqual({
			n: 0,
		});
	});

	test("a closed ticket cannot be claimed, but reopening it in progress claims", () => {
		const { tickets, session } = setup();
		const a = session("a");
		tickets.update("gs-1", { status: "closed" });
		expect(() => tickets.claim("gs-1", a)).toThrow("gs-1 is closed");
		expect(errorCode(() => tickets.claim("gs-1", a))).toBe("conflict");
		const reopened = tickets.update("gs-1", {
			status: "in_progress",
			sessionId: a,
		});
		expect(reopened.claim?.session).toBe(a);
	});

	test("any update with an ended or unknown session is not_found", () => {
		const { tickets, sessions, session } = setup();
		const a = session("a");
		sessions.end(a);
		for (const input of [
			{ sessionId: a, status: "in_review" },
			{ sessionId: a, status: "open" },
			{ sessionId: a, title: "x" },
			{ sessionId: 99, status: "in_review" },
		] as const) {
			expect(errorCode(() => tickets.update("gs-1", input))).toBe("not_found");
		}
		expect(tickets.get("gs-1")).toMatchObject({ status: "open", title: "t" });
	});

	test("closing by another session names both holder and closer", () => {
		const { tickets, session, messages } = setup();
		const a = session("a");
		const b = session("b");
		tickets.claim("gs-1", a);
		tickets.update("gs-1", { status: "closed", sessionId: b });
		expect(messages().at(-1)).toBe(
			"claim of claude@laptop#1 released on close by claude@laptop#2",
		);
	});

	test("claim with a worker shows it; re-claim hands off, assigns and unassigns", () => {
		const { tickets, workers, session, messages, clock } = setup();
		const a = session("a");
		tickets.claim("gs-1", a, { worker: "w2" });
		const claim = () => tickets.get("gs-1").claim;
		expect(claim()?.worker).toEqual({
			name: "w2",
			agent_type: null,
			last_seen_at: "2026-01-01T00:00:00.000Z",
			quiet: false,
		});
		tickets.claim("gs-1", a, { worker: "w2" });
		tickets.claim("gs-1", a);
		expect(claim()?.worker?.name).toBe("w2");
		tickets.claim("gs-1", a, { worker: "w3" });
		expect(claim()?.worker?.name).toBe("w3");
		tickets.claim("gs-1", a, { noWorker: true });
		expect(claim()?.worker).toBeNull();
		tickets.claim("gs-1", a, { noWorker: true });
		tickets.claim("gs-1", a, { worker: "w3" });
		expect(messages()).toEqual([
			"claimed by claude@laptop#1 for worker w2",
			"handed from w2 to w3 by claude@laptop#1",
			"worker w3 unassigned",
			"assigned to w3 by claude@laptop#1",
		]);
		expect(workers.list().map((w) => w.name)).toEqual(["w2", "w3"]);
		clock.advance(11);
		expect(claim()?.worker?.quiet).toBe(true);
		expect(
			errorCode(() =>
				tickets.claim("gs-1", a, { worker: "w3", noWorker: true }),
			),
		).toBe("invalid_argument");
	});

	test("update to in_progress passes the worker through", () => {
		const { tickets, session } = setup();
		const a = session("a");
		tickets.update("gs-1", {
			status: "in_progress",
			sessionId: a,
			worker: "w1",
		});
		expect(tickets.get("gs-1").claim?.worker?.name).toBe("w1");
		tickets.update("gs-1", {
			status: "in_progress",
			sessionId: a,
			noWorker: true,
		});
		expect(tickets.get("gs-1").claim?.worker).toBeNull();
	});

	test("takeover replaces the worker with the new session's", () => {
		const { tickets, clock, session } = setup();
		const a = session("a");
		const b = session("b");
		tickets.claim("gs-1", a, { worker: "w1" });
		clock.advance(31);
		tickets.claim("gs-1", b);
		expect(tickets.get("gs-1").claim?.worker).toBeNull();
	});

	test("release, close, to_verify and reopen drop the worker with the claim", () => {
		const { tickets, db, session } = setup();
		const a = session("a");
		const workerClaims = () =>
			(
				db
					.prepare(
						"SELECT count(*) AS n FROM ticket_claim WHERE worker_id IS NOT NULL",
					)
					.get() as { n: number }
			).n;
		tickets.claim("gs-1", a, { worker: "w1" });
		expect(workerClaims()).toBe(1);
		tickets.release("gs-1", a);
		expect(workerClaims()).toBe(0);
		for (const status of ["closed", "to_verify", "open"] as const) {
			tickets.update("gs-1", {
				status: "in_progress",
				sessionId: a,
				worker: "w1",
			});
			expect(workerClaims()).toBe(1);
			tickets.update("gs-1", { status, sessionId: a, force: true });
			expect(workerClaims()).toBe(0);
			expect(tickets.get("gs-1").claim).toBeNull();
		}
	});

	test("an empty worker is invalid_argument on first claim and re-claim", () => {
		const { tickets, session } = setup();
		const a = session("a");
		expect(errorCode(() => tickets.claim("gs-1", a, { worker: "" }))).toBe(
			"invalid_argument",
		);
		tickets.claim("gs-1", a);
		expect(errorCode(() => tickets.claim("gs-1", a, { worker: " " }))).toBe(
			"invalid_argument",
		);
	});
});
