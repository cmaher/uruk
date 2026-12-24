import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentSession, routes, type TicketDetail } from "@uruk/contract";
import { expect, test } from "vitest";
import { Client } from "../client.js";
import { localHost } from "../session.js";
import { SocketTransport } from "../transport.js";
import { WAKE_TEXT } from "../wake.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

/** A stub `rex` (never the real one): logs its argv, one `|`-joined line per call; fails when told to. */
function stubRex(dir: string, fail = false): { bin: string; log: string } {
	const bin = join(dir, "rex-stub");
	const log = join(dir, "rex-stub.log");
	writeFileSync(
		bin,
		`#!/bin/sh
line=""
for a in "$@"; do line="$line|$a"; done
printf '%s\\n' "$line" >>"${log}"
${fail ? 'echo "no such block" >&2; exit 3' : "exit 0"}
`,
	);
	chmodSync(bin, 0o755);
	return { bin, log };
}

const calls = (log: string): string[] => {
	try {
		return readFileSync(log, "utf8").trim().split("\n");
	} catch {
		return [];
	}
};

/** A session in a Rex pane whose turn ended 10 minutes ago, as the Stop hook leaves it. */
async function idleSession(client: Client, id: string, block: string) {
	const { data } = await client.call(routes.registerSession, {
		body: {
			harness: "claude",
			harness_session_id: id,
			host: localHost(),
			pid: 1,
			cwd: "/w",
			rex_block: block,
			rex_server: "mini",
		},
	});
	await client.call(routes.turnEndSession, { params: { id: String(data.id) } });
	return data as AgentSession;
}

test("agent send and queue add wake an idle session with the right rex calls", async () => {
	const { json, run, dir, advance } = e2e();
	const client = new Client(new SocketTransport(e2e().socketPath));
	const rex = stubRex(dir);
	const env = { REX: rex.bin };
	await json(["project", "add", "gs"]);
	const a = (await json<TicketDetail>(["ticket", "create", "A", "-p", "gs"]))
		.id;
	const b = (await json<TicketDetail>(["ticket", "create", "B", "-p", "gs"]))
		.id;
	const idle = await idleSession(client, "idle", "block:7");
	advance(10);

	const sent = await run(["agent", "send", idle.name, "hello"], { env });
	expect([sent.code, sent.stderr]).toEqual([0, ""]);
	expect(calls(rex.log)).toEqual([
		`|-S|mini|send|-b|block:7|${WAKE_TEXT}`,
		"|-S|mini|send-key|-b|block:7|enter",
	]);

	// a queue add 11 minutes later wakes it again (past the 10-minute throttle)
	await client.call(routes.turnEndSession, { params: { id: String(idle.id) } });
	advance(11);
	await client.call(routes.bindSessionQueue, {
		params: { id: String(idle.id) },
		body: { queue: "work" },
	});
	const added = await run(["queue", "add", a, "--queue", idle.name], { env });
	expect([added.code, added.stderr]).toEqual([0, ""]);
	expect(calls(rex.log)).toHaveLength(4);

	// wake_idle = false: no wake and nothing marked
	writeFileSync(
		join(dir, "..", "home", "config.toml"),
		"[agents]\nwake_idle = false\n",
	);
	await client.call(routes.turnEndSession, { params: { id: String(idle.id) } });
	advance(11);
	await run(["queue", "add", b, "--queue", idle.name], { env });
	expect(calls(rex.log)).toHaveLength(4);
});

test("a failing rex is one warning and the send still exits 0", async () => {
	const { run, dir, advance } = e2e();
	const client = new Client(new SocketTransport(e2e().socketPath));
	const rex = stubRex(dir, true);
	const idle = await idleSession(client, "idle", "block:7");
	advance(10);
	const sent = await run(["agent", "send", idle.name, "hello"], {
		env: { REX: rex.bin },
	});
	expect(sent.code).toBe(0);
	expect(sent.stdout).toBe(`Sent to ${idle.name}\n`);
	expect(sent.stderr).toBe(
		`warning: could not wake ${idle.name}: rex failed: no such block\n`,
	);
});
