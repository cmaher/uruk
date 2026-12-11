import { hostname } from "node:os";
import type { AgentSession } from "@uruk/contract";
import { describe, expect, test } from "vitest";
import { Client } from "./client.js";
import type { Ctx } from "./context.js";
import { ancestors, callingSession, nearestSession } from "./session.js";
import type { Outgoing, Transport } from "./transport.js";

function session(
	id: number,
	pid: number,
	lastSeen = "2026-01-01T00:00:00.000Z",
): AgentSession {
	return {
		id,
		name: `claude@mini#${id}`,
		harness: "claude",
		harness_session_id: `h${id}`,
		host: "mini",
		pid,
		cwd: "/w",
		project: null,
		repo: null,
		branch: null,
		started_at: lastSeen,
		last_seen_at: lastSeen,
		ended_at: null,
		stale: false,
		claims: [],
	};
}

// 50 (shell) -> 40 (claude) -> 30 (zsh) -> 20 (launchd child) -> 1
const TABLE = new Map([
	[50, 40],
	[40, 30],
	[30, 20],
	[20, 1],
	[1, 0],
]);

describe("ancestors", () => {
	test("walks parents nearest first, stopping before pid 1", () => {
		expect(ancestors(50, TABLE)).toEqual([40, 30, 20]);
		expect(ancestors(20, TABLE)).toEqual([]);
	});

	test("stops at a missing pid or a cycle", () => {
		expect(ancestors(7, TABLE)).toEqual([]);
		expect(ancestors(5, new Map([[5, 6]]))).toEqual([6]);
		expect(
			ancestors(
				5,
				new Map([
					[5, 6],
					[6, 7],
					[7, 6],
				]),
			),
		).toEqual([6, 7]);
	});
});

describe("nearestSession", () => {
	test("the nearest ancestor with a session wins", () => {
		const sessions = [session(1, 20), session(2, 40)];
		expect(nearestSession([40, 30, 20], sessions)?.id).toBe(2);
		expect(nearestSession([30, 20], sessions)?.id).toBe(1);
		expect(nearestSession([30], sessions)).toBeNull();
	});

	test("a reused pid picks the most recently seen session", () => {
		const sessions = [
			session(1, 40, "2026-01-01T00:05:00.000Z"),
			session(2, 40, "2026-01-01T00:01:00.000Z"),
		];
		expect(nearestSession([40], sessions)?.id).toBe(1);
	});
});

describe("callingSession", () => {
	test("asks for this host's sessions once and matches the process ancestry", async () => {
		const sent: Outgoing[] = [];
		const transport: Transport = {
			label: "fake",
			async send(req) {
				sent.push(req);
				return {
					status: 200,
					text: JSON.stringify({ data: [session(3, 4242)] }),
				};
			},
		};
		const ctx = { client: new Client(transport) } as Ctx;
		const table = new Map([
			[process.pid, 4242],
			[4242, 1],
		]);
		expect((await callingSession(ctx, async () => table))?.id).toBe(3);
		expect(
			await callingSession(ctx, async () => new Map([[process.pid, 1]])),
		).toBeNull();
		const path = `/api/agents/sessions?${new URLSearchParams({ all: "true", host: hostname() })}`;
		expect(sent.map((r) => r.path)).toEqual([path, path]);
	});
});
