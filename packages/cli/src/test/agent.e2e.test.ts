import {
	type AgentMessage,
	type AgentSession,
	routes,
	type TicketDetail,
} from "@uruk/contract";
import { expect, test } from "vitest";
import { Client } from "../client.js";
import { localHost } from "../session.js";
import { SocketTransport } from "../transport.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

/** Registers a session as a hook would; `pid` defaults to this test process, the CLI's parent. */
async function register(client: Client, id: string, pid = process.pid) {
	const { data } = await client.call(routes.registerSession, {
		body: {
			harness: "claude",
			harness_session_id: id,
			host: localHost(),
			pid,
			cwd: "/w",
		},
	});
	return data;
}

test("to_verify inside a session releases the claim and shows in ticket show", async () => {
	const { json } = e2e();
	const client = new Client(new SocketTransport(e2e().socketPath));
	await json(["project", "add", "gs"]);
	const id = (await json<TicketDetail>(["ticket", "create", "A", "-p", "gs"]))
		.id;
	await register(client, "tv");
	const held = await json<TicketDetail>([
		"ticket",
		"update",
		id,
		"--status",
		"in_progress",
	]);
	expect(held.claim).not.toBeNull();
	const done = await json<TicketDetail>([
		"ticket",
		"update",
		id,
		"--status",
		"to_verify",
	]);
	expect(done.status).toBe("to_verify");
	expect(done.claim).toBeNull();
	const shown = await json<TicketDetail>(["ticket", "show", id]);
	expect([shown.status, shown.claim]).toEqual(["to_verify", null]);
});

test("status changes claim only inside a session; claim, release, show and agent ls", async () => {
	const { json, run, socketPath } = e2e();
	const client = new Client(new SocketTransport(socketPath));
	await json(["project", "add", "gs"]);
	const a = (await json<TicketDetail>(["ticket", "create", "A", "-p", "gs"]))
		.id;
	const b = (await json<TicketDetail>(["ticket", "create", "B", "-p", "gs"]))
		.id;

	// A plain shell: no session, no claim.
	const plain = await json<TicketDetail>([
		"ticket",
		"update",
		a,
		"--status",
		"in_progress",
	]);
	expect(plain.claim).toBeNull();
	const outside = await run(["ticket", "claim", a]);
	expect(outside.code).toBe(2);
	expect(outside.stderr).toContain(
		"no ancestor process is a registered agent session on this host (sessions are registered by the uruk agent hooks)",
	);

	const mine = await register(client, "mine");
	const other = await register(client, "other", 999_999);
	await json(["ticket", "update", a, "--status", "open"]);
	const started = await json<TicketDetail>([
		"ticket",
		"update",
		a,
		"--status",
		"in_progress",
	]);
	expect(started.claim?.name).toBe(mine.name);
	expect((await run(["ticket", "show", a])).stdout).toMatch(
		new RegExp(
			`^Held by: +${mine.name.replace(/[.#]/g, "\\$&")} \\(last seen 0m ago\\)$`,
			"m",
		),
	);

	await client.call(routes.claimTicket, {
		params: { ref: b },
		body: { session_id: other.id },
	});
	const conflict = await run(["ticket", "claim", b]);
	expect(conflict.code).toBe(1);
	expect(conflict.stderr).toContain(
		`error[conflict]: ${b} is held by ${other.name}, last seen 0m ago; use --force to take it over\n`,
	);
	expect((await run(["ticket", "claim", b, "--force"])).stdout).toBe(
		`Claimed ${b}\n`,
	);

	const sessions = await json<AgentSession[]>(["agent", "ls"]);
	expect(sessions.map((s) => [s.name, s.claims.map((c) => c.id)])).toEqual([
		[mine.name, [a, b]],
		[other.name, []],
	]);
	const text = (await run(["agent", "ls"])).stdout;
	expect(text).toMatch(/^SESSION +LAST SEEN +WHERE +QUEUE +HOLDS$/m);
	expect(text).toContain(`${a}, ${b}`);
	expect(text).toContain("2 session(s)");

	const held = await json<{ tickets: TicketDetail[] }>([
		"ticket",
		"list",
		"-q",
		`holder:${mine.name}`,
	]);
	expect(held.tickets.map((t) => t.id).sort()).toEqual([a, b].sort());

	expect((await run(["ticket", "release", b])).stdout).toBe(`Released ${b}\n`);
	expect((await run(["ticket", "release", b])).stdout).toBe(
		`${b} was not held\n`,
	);
	const closed = await json<TicketDetail>(["ticket", "close", a]);
	expect(closed.claim).toBeNull();
	const activities = (await json<TicketDetail>(["ticket", "show", a]))
		.activities;
	expect(activities.at(-1)?.message).toBe(`released by ${mine.name}`);

	await client.call(routes.endSession, { params: { id: String(mine.id) } });
	expect((await run(["ticket", "release", b])).code).toBe(2);
	expect((await run(["agent", "ls"])).stdout).not.toContain(mine.name);
});

test("a failed session lookup warns and the status change goes ahead unclaimed", async () => {
	const { json, run, socketPath } = e2e();
	const client = new Client(new SocketTransport(socketPath));
	await json(["project", "add", "gs"]);
	const a = (await json<TicketDetail>(["ticket", "create", "A", "-p", "gs"]))
		.id;
	await register(client, "mine");
	// No PATH: `ps` cannot run.
	const noPs = { env: { PATH: "" } };
	const res = await run(
		["ticket", "update", a, "--status", "in_progress"],
		noPs,
	);
	expect(res.code).toBe(0);
	expect(res.stderr).toMatch(/^warning: could not detect agent session: ps/);
	expect(res.stdout).toBe(`Updated ${a}\n`);
	expect((await json<TicketDetail>(["ticket", "show", a])).claim).toBeNull();
	expect((await run(["ticket", "claim", a], noPs)).code).toBe(1);
});

test("agent send mails from the calling session or a human; inbox needs a session", async () => {
	const { json, run, socketPath } = e2e();
	const client = new Client(new SocketTransport(socketPath));
	await json(["project", "add", "gs"]);
	const a = (await json<TicketDetail>(["ticket", "create", "A", "-p", "gs"]))
		.id;
	const other = await register(client, "other", 999_999);

	// No session yet: sent as a human; inbox is a usage error.
	const human = await json<AgentMessage>([
		"agent",
		"send",
		other.name,
		"from a human",
	]);
	expect(human).toMatchObject({ from: null, to_session: other.name });
	expect((await run(["agent", "inbox"])).code).toBe(2);

	const mine = await register(client, "mine");
	expect((await run(["agent", "send", a, "about A"])).stdout).toBe(
		`Sent to ${a}\n`,
	);
	await client.call(routes.claimTicket, {
		params: { ref: a },
		body: { session_id: mine.id },
	});
	await client.call(routes.sendMessage, {
		body: { from_session_id: other.id, to: mine.name, body: "hello mine" },
	});
	expect((await run(["agent", "inbox"])).stdout).toBe(
		`from ${mine.name} re ${a} 0m ago: about A\nfrom ${other.name} 0m ago: hello mine\n`,
	);
	await client.call(routes.heartbeatSession, {
		params: { id: String(mine.id) },
	});
	expect((await run(["agent", "inbox"])).stdout).toBe("No mail.\n");
	expect(await json<AgentMessage[]>(["agent", "inbox", "--all"])).toHaveLength(
		2,
	);

	// Text output folds line breaks and controls: one line per message. JSON keeps the body.
	const raw = "two\nlines\u001b[2J\r\nend";
	expect((await run(["agent", "send", mine.name, "--", raw])).stdout).toBe(
		`Sent to ${mine.name}\n`,
	);
	expect((await run(["agent", "inbox"])).stdout).toBe(
		`from ${mine.name} 0m ago: two lines [2J end\n`,
	);
	expect((await json<AgentMessage[]>(["agent", "inbox"]))[0]?.body).toBe(raw);
	expect(
		(await json<AgentMessage>(["agent", "send", mine.name, "--", "-dash"]))
			.body,
	).toBe("-dash");

	const ended = await run(["agent", "send", "claude@laptop#99", "x"]);
	expect(ended.code).toBe(1);
	expect(ended.stderr).toContain("error[not_found]");
});
