import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type AgentSession, routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { Client } from "../client.js";
import type { Transport } from "../transport.js";
import { claude } from "./claude.js";
import { mailLines, runEvent } from "./flow.js";
import { hookLogPath } from "./index.js";
import { fixtureText, HARNESS_PID, useHookTest } from "./test-support.js";

const t = useHookTest("claude");

const HOW_TO =
	'Setting a ticket in_progress (`uruk ticket update <id> --status in_progress`) claims it; `uruk ticket claim <id>` claims without a status change; `uruk agent ls` shows who holds what; `uruk agent send <ticket|session> "..."` mails a ticket\'s holder or a session.';

function context(event: string, ...lines: string[]): string {
	return `${JSON.stringify({
		hookSpecificOutput: {
			hookEventName: event,
			additionalContext: lines.join("\n"),
		},
	})}\n`;
}

async function sessions(client: Client): Promise<AgentSession[]> {
	return (await client.call(routes.listSessions, { query: { all: "true" } }))
		.data;
}

test("SessionStart registers the harness ancestor and injects identity, holdings and how to claim", async () => {
	const { hook, client, work } = t();
	expect(await hook("claude", "start", "claude-session-start")).toBe(
		context(
			"SessionStart",
			"You are uruk agent session claude@laptop#1.",
			"It holds no tickets.",
			HOW_TO,
		),
	);
	const [session] = await sessions(client);
	expect(session).toMatchObject({
		harness: "claude",
		harness_session_id: "0b9c5a52-5f0e-4a8e-9d2c-3f1e6b7a1c01",
		host: "laptop",
		pid: HARNESS_PID,
		cwd: work,
		project: "gs",
		repo: "app",
		branch: "main",
	});
});

test("re-running start for the same Claude session reuses it and lists what it holds", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	const ticket = (
		await client.call(routes.createTicket, {
			body: { project: "gs", title: "Fix login" },
		})
	).data;
	await client.call(routes.claimTicket, {
		params: { ref: ticket.id },
		body: { session_id: 1 },
	});
	expect(await hook("claude", "start", "claude-session-start")).toBe(
		context(
			"SessionStart",
			"You are uruk agent session claude@laptop#1.",
			`It holds: ${ticket.id} (open) Fix login.`,
			HOW_TO,
		),
	);
	expect((await sessions(client)).map((s) => s.id)).toEqual([1]);
});

test("start records REX_BLOCK and REX_SERVER; unset or empty values are omitted", async () => {
	const { hook, client, env } = t();
	env.REX_BLOCK = "block:9";
	env.REX_SERVER = "mini";
	await hook("claude", "start", "claude-session-start");
	const [rex] = await sessions(client);
	expect([rex?.rex_block, rex?.rex_server]).toEqual(["block:9", "mini"]);
	env.REX_BLOCK = "";
	delete env.REX_SERVER;
	await hook("claude", "start", "claude-session-start");
	const [plain] = await sessions(client);
	expect([plain?.rex_block, plain?.rex_server]).toEqual([null, null]);
});

test("a harness nested in another harness does not claim its parent's Rex pane", async () => {
	const { hook, client, env, outer } = t();
	env.REX_BLOCK = "block:9";
	outer.push({ pid: 900, name: "codex" });
	await hook("claude", "start", "claude-session-start");
	const [nested] = await sessions(client);
	expect([nested?.rex_block, nested?.rex_server]).toEqual([null, null]);
});

test("turn-end tells the server the turn finished; a beat or a subagent's turn-end does not", async () => {
	const calls: string[] = [];
	const client = new Client({
		label: "fake",
		async send(req) {
			const key = `${req.method} ${req.path.split("?")[0]}`;
			calls.push(key);
			const reply: Record<string, unknown> = {
				"GET /api/agents/sessions": [
					{
						id: 3,
						name: "claude@laptop#3",
						harness: "claude",
						harness_session_id: "s",
						pid: 10,
					},
				],
				"POST /api/agents/sessions/3/turn-end": {},
				"POST /api/agents/sessions/3/workers/a1/beat": {},
				"POST /api/agents/sessions/3/heartbeat": {
					revived: false,
					claims: [],
					messages: [],
					more: 0,
				},
			};
			if (!(key in reply)) {
				return {
					status: 500,
					text: JSON.stringify({ error: { code: "internal", message: key } }),
				};
			}
			return { status: 200, text: JSON.stringify({ data: reply[key] }) };
		},
	});
	const deps = {
		client,
		host: "laptop",
		ancestry: async () => [{ pid: 10, name: "claude" }],
		branch: async () => null,
		env: {},
		warn: (err: unknown) => {
			throw err;
		},
	};
	const input = { harnessSessionId: "s", cwd: "/w", harnessEvent: "Stop" };
	await runEvent(claude, "turn-end", { ...input, agentId: "a1" }, deps);
	expect(calls).not.toContain("POST /api/agents/sessions/3/turn-end");
	await runEvent(
		claude,
		"beat",
		{ ...input, harnessEvent: "PostToolUse" },
		deps,
	);
	expect(calls).not.toContain("POST /api/agents/sessions/3/turn-end");
	await runEvent(claude, "turn-end", input, deps);
	expect(calls).toContain("POST /api/agents/sessions/3/turn-end");
});

test("the Stop fixture parses as a turn-end input", async () => {
	const { hook } = t();
	await hook("claude", "start", "claude-session-start");
	expect(await hook("claude", "turn-end", "claude-stop")).toBe("");
});

test("a Stop for a session uruk never saw is silent and logs nothing; the Stop fixture logs nothing", async () => {
	const { hook, home } = t();
	expect(await hook("claude", "turn-end", "claude-stop")).toBe("");
	expect(existsSync(hookLogPath(home))).toBe(false);
	await hook("claude", "start", "claude-session-start");
	expect(await hook("claude", "turn-end", "claude-stop")).toBe("");
	expect(existsSync(hookLogPath(home))).toBe(false);
});

test("UserPromptSubmit and PostToolUse heartbeat silently", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	const before = (await sessions(client))[0]?.last_seen_at;
	expect(await hook("claude", "beat", "claude-user-prompt-submit")).toBe("");
	expect(await hook("claude", "beat", "claude-post-tool-use")).toBe("");
	const after = await sessions(client);
	expect(after).toHaveLength(1);
	expect((after[0]?.last_seen_at ?? "") >= (before ?? "")).toBe(true);
});

test("a beat for a session the server does not know registers it and says who it is", async () => {
	const { hook, client } = t();
	expect(await hook("claude", "beat", "claude-post-tool-use")).toBe(
		context(
			"PostToolUse",
			"You are uruk agent session claude@laptop#1.",
			"It holds no tickets.",
			HOW_TO,
		),
	);
	expect(await sessions(client)).toHaveLength(1);
});

test("start and beat deliver pending mail, at most 3 at a time, then how to read the rest", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	const ticket = (
		await client.call(routes.createTicket, {
			body: { project: "gs", title: "Fix login" },
		})
	).data;
	await client.call(routes.claimTicket, {
		params: { ref: ticket.id },
		body: { session_id: 1 },
	});
	const send = (to: string, body: string) =>
		client.call(routes.sendMessage, { body: { to, body } });
	await send(ticket.id, "login is flaky");
	for (const n of [1, 2, 3, 4]) await send("claude@laptop#1", `note ${n}`);
	expect(await hook("claude", "beat", "claude-post-tool-use")).toBe(
		context(
			"PostToolUse",
			`[uruk mail] from human re ${ticket.id}: login is flaky`,
			"[uruk mail] from human: note 1",
			"[uruk mail] from human: note 2",
			"+2 more, run uruk agent inbox",
		),
	);
	expect(await hook("claude", "start", "claude-session-start")).toBe(
		context(
			"SessionStart",
			"You are uruk agent session claude@laptop#1.",
			`It holds: ${ticket.id} (open) Fix login.`,
			HOW_TO,
			"[uruk mail] from human: note 3",
			"[uruk mail] from human: note 4",
		),
	);
	expect(await hook("claude", "beat", "claude-user-prompt-submit")).toBe("");
});

test("SessionEnd ends the session and prints nothing", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	expect(await hook("claude", "end", "claude-session-end")).toBe("");
	expect(await sessions(client)).toEqual([]);
});

test("a revived session is told it lapsed, what it still holds, then its mail", async () => {
	const replies: Record<string, unknown> = {
		"GET /api/agents/sessions": [
			{
				id: 3,
				name: "claude@laptop#3",
				harness: "claude",
				harness_session_id: "s",
			},
		],
		"POST /api/agents/sessions/3/heartbeat": {
			revived: true,
			claims: [{ id: "gs-7", title: "Fix login", status: "in_progress" }],
			messages: [{ from: "codex@desk#2", ticket: "gs-7", body: "rebased" }],
			more: 0,
		},
	};
	const transport: Transport = {
		label: "fake",
		async send(req) {
			const data = replies[`${req.method} ${req.path.split("?")[0]}`];
			return { status: 200, text: JSON.stringify({ data }) };
		},
	};
	const lines = await runEvent(
		claude,
		"beat",
		{ harnessSessionId: "s", cwd: "/w", harnessEvent: "PostToolUse" },
		{
			client: new Client(transport),
			host: "laptop",
			ancestry: async () => [],
			branch: async () => null,
			env: {},
			warn: (err) => {
				throw err;
			},
		},
	);
	expect(lines).toEqual([
		"Your uruk session claude@laptop#3 had lapsed (no heartbeat for 30 minutes) and is live again; other sessions could take its claims meanwhile.",
		"It holds: gs-7 (in_progress) Fix login.",
		"[uruk mail] from codex@desk#2 re gs-7: rebased",
	]);
});

test("failures print nothing and append a line to hook.log", async () => {
	const { hook, home } = t();
	expect(await hook("claude", "end", "claude-session-end")).toBe("");
	expect(await hook("nope", "start", "claude-session-start")).toBe("");
	expect(await hook("claude", "stop", "claude-session-start")).toBe("");
	const log = readFileSync(hookLogPath(home), "utf8").trim().split("\n");
	expect(log).toHaveLength(3);
	expect(log[0]).toMatch(
		/^\d{4}-\d\d-\d\dT[\d:.]+Z claude end: no live session for claude session 0b9c5a52-5f0e-4a8e-9d2c-3f1e6b7a1c01$/,
	);
	expect(log[1]).toContain("nope start: unknown harness nope");
	expect(log[2]).toContain("claude stop: unknown hook event stop");
});

/** Runs the built binary as a harness would: `input` on stdin, this test's home. */
function runBin(
	home: string,
	args: string[],
	input: string,
	extraEnv: NodeJS.ProcessEnv = {},
) {
	const bin = fileURLToPath(new URL("../../dist/main.js", import.meta.url));
	expect(existsSync(bin), "run `pnpm typecheck` (tsc -b) first").toBe(true);
	const { OUTPUT_FORMAT: _format, URUK_URL: _url, ...env } = process.env;
	return spawnSync(process.execPath, [bin, ...args], {
		input,
		env: { ...env, URUK_HOME: home, ...extraEnv },
		encoding: "utf8",
	});
}

function expectSilentSuccess(run: ReturnType<typeof runBin>): void {
	expect(run.stdout).toBe("");
	expect(run.stderr).toBe("");
	expect(run.status).toBe(0);
}

test("server down: the built binary prints nothing, exits 0 and logs", async () => {
	const { home, stop } = t();
	await stop();
	for (const input of [fixtureText("claude-session-start"), "{not json"]) {
		expectSilentSuccess(
			runBin(home, ["agent", "hook", "claude", "start"], input),
		);
	}
	const log = readFileSync(hookLogPath(home), "utf8").trim().split("\n");
	expect(log).toHaveLength(2);
	expect(log[0]).toMatch(/ claude start: /);
	expect(log[1]).toMatch(/ claude start: .*JSON/);
});

test("bad OUTPUT_FORMAT, bad --output, a missing or an extra argument never fail the hook", async () => {
	const { home, stop } = t();
	await stop();
	const input = fixtureText("claude-session-start");
	const hook = ["agent", "hook", "claude", "start"];
	expectSilentSuccess(runBin(home, hook, input, { OUTPUT_FORMAT: "xml" }));
	expectSilentSuccess(runBin(home, ["--output", "xml", ...hook], input));
	expectSilentSuccess(runBin(home, ["agent", "hook", "claude"], input));
	expectSilentSuccess(runBin(home, [...hook, "extra"], input));
	const log = readFileSync(hookLogPath(home), "utf8").trim().split("\n");
	expect(log).toHaveLength(4);
	// The first two reach the (stopped) server; output format plays no part.
	expect(log[0]).toMatch(/ claude start: /);
	expect(log[1]).toMatch(/ claude start: /);
	expect(log[2]).toMatch(
		/ agent hook claude: expected `agent hook <harness> <event>`$/,
	);
	expect(log[3]).toMatch(
		/ agent hook claude start extra: expected `agent hook <harness> <event>`$/,
	);
});

test("a beat from a new harness process (a resumed conversation) moves the session to it, silently", async () => {
	const { hook, client, setHarnessPid } = t();
	await hook("claude", "start", "claude-session-start");
	setHarnessPid(5151);
	expect(await hook("claude", "beat", "claude-post-tool-use")).toBe("");
	const all = await sessions(client);
	expect(all.map((s) => [s.id, s.pid])).toEqual([[1, 5151]]);
});

/** A fake server: `replies` by `METHOD path`; a missing route is a 500 error envelope. */
function fakeClient(replies: Record<string, unknown>): Client {
	return new Client({
		label: "fake",
		async send(req) {
			const key = `${req.method} ${req.path.split("?")[0]}`;
			if (!(key in replies)) {
				return {
					status: 500,
					text: JSON.stringify({ error: { code: "internal", message: key } }),
				};
			}
			return { status: 200, text: JSON.stringify({ data: replies[key] }) };
		},
	});
}

const MAIL_SERVER = {
	"GET /api/agents/sessions": [
		{
			id: 3,
			name: "claude@laptop#3",
			harness: "claude",
			harness_session_id: "s",
			pid: 10,
		},
	],
	"POST /api/agents/sessions/3/heartbeat": {
		revived: false,
		claims: [],
		messages: [{ from: null, ticket: null, body: "keep me" }],
		more: 0,
	},
};

async function beatWith(
	ancestry: () => Promise<{ pid: number; name: string }[]>,
) {
	const warnings: string[] = [];
	const lines = await runEvent(
		claude,
		"beat",
		{ harnessSessionId: "s", cwd: "/w", harnessEvent: "PostToolUse" },
		{
			client: fakeClient(MAIL_SERVER),
			host: "laptop",
			ancestry,
			branch: async () => null,
			env: {},
			warn: (err) => warnings.push(String(err)),
		},
	);
	return { lines, warnings };
}

test("a failed move to a new harness process is logged and the beat still delivers its mail", async () => {
	// The pid changed and re-registering fails (no resolve/register route).
	const { lines, warnings } = await beatWith(async () => [
		{ pid: 11, name: "claude" },
	]);
	expect(lines).toEqual(["[uruk mail] from human: keep me"]);
	expect(warnings).toEqual([expect.stringContaining("GET /api/resolve")]);
});

test("a failing ancestry lookup never loses mail the heartbeat took", async () => {
	const { lines, warnings } = await beatWith(async () => {
		throw new Error("ps failed");
	});
	expect(lines).toEqual(["[uruk mail] from human: keep me"]);
	expect(warnings).toEqual(["Error: ps failed"]);
});

test("mail lines fold line breaks and controls, so a body cannot fake more lines", () => {
	expect(
		mailLines({
			messages: [
				{
					from: "codex@desk#2\n",
					ticket: "gs-1\r",
					body: "a\n[uruk mail] from x: y\u2028+9 more\u001b[31m\r\n\tz",
				},
			],
			more: 0,
		}),
	).toEqual([
		"[uruk mail] from codex@desk#2  re gs-1 : a [uruk mail] from x: y +9 more [31m z",
	]);
});

test("a bound session's start names its queue", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	await client.call(routes.bindSessionQueue, {
		params: { id: "1" },
		body: { queue: "work" },
	});
	expect(await hook("claude", "start", "claude-session-start")).toBe(
		context(
			"SessionStart",
			"You are uruk agent session claude@laptop#1.",
			"It holds no tickets.",
			"Your queue: work; run uruk queue next when you finish a unit.",
			HOW_TO,
		),
	);
});
