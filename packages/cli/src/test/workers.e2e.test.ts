import { routes, type TicketDetail } from "@uruk/contract";
import { expect, test } from "vitest";
import { Client } from "../client.js";
import { localHost } from "../session.js";
import { SocketTransport } from "../transport.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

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

test("worker start/beat/end/ls, claim with worker, hand-off, --no-worker and displays", async () => {
	const { json, run, socketPath } = e2e();
	const client = new Client(new SocketTransport(socketPath));
	await json(["project", "add", "gs"]);
	const a = (await json<TicketDetail>(["ticket", "create", "A", "-p", "gs"]))
		.id;
	const b = (await json<TicketDetail>(["ticket", "create", "B", "-p", "gs"]))
		.id;

	// Outside a session every worker command is a usage error.
	for (const args of [
		["agent", "worker", "start", "scout"],
		["agent", "worker", "beat", "scout"],
		["agent", "worker", "end", "scout"],
		["ticket", "update", a, "--status", "in_progress", "--worker", "scout"],
	]) {
		expect((await run(args)).code).toBe(2);
	}

	const mine = await register(client, "mine");
	expect(
		(await run(["agent", "worker", "start", "scout", "--type", "Explore"]))
			.stdout,
	).toBe("Started worker scout\n");
	expect((await run(["agent", "worker", "start", "None!"])).code).toBe(1);

	// Usage errors.
	expect(
		(await run(["ticket", "claim", a, "--worker", "scout", "--no-worker"]))
			.code,
	).toBe(2);
	expect((await run(["ticket", "update", a, "--worker", "scout"])).code).toBe(
		2,
	);
	expect(
		(
			await run([
				"ticket",
				"update",
				a,
				"--status",
				"to_verify",
				"--worker",
				"scout",
			])
		).code,
	).toBe(2);

	// A claim for a worker; a worker made on the spot; hand-off.
	const claimed = await json<TicketDetail>([
		"ticket",
		"claim",
		a,
		"--worker",
		"scout",
	]);
	expect(claimed.claim?.worker).toMatchObject({
		name: "scout",
		agent_type: "Explore",
	});
	await json([
		"ticket",
		"update",
		b,
		"--status",
		"in_progress",
		"--worker",
		"helper",
	]);
	const handed = await json<TicketDetail>([
		"ticket",
		"claim",
		a,
		"--worker",
		"helper",
	]);
	expect(handed.claim?.worker?.name).toBe("helper");
	expect(handed.activities.map((x) => x.message)).toContain(
		`handed from scout to helper by ${mine.name}`,
	);
	await json(["ticket", "claim", a, "--worker", "scout"]);

	expect((await run(["ticket", "show", a])).stdout).toMatch(
		/^Held by: .* \(last seen 0m ago\) · worker scout \(Explore, active 0m ago\)$/m,
	);
	const ls = (await run(["agent", "worker", "ls"])).stdout;
	expect(ls).toMatch(/^WORKER +TYPE +AGENT ID +ACTIVE +HOLDS$/m);
	expect(ls).toContain(`${mine.name}/scout`);
	expect(ls).toContain(a);
	expect(ls).toContain(`${mine.name}/helper`);
	const agentLs = (await run(["agent", "ls"])).stdout;
	expect(agentLs).toContain(`${mine.name}/scout Explore 0m ago: ${a}`);
	const lsJson = await json<{ name: string }[]>(["agent", "worker", "ls"]);
	expect(lsJson.map((w) => w.name)).toEqual(["scout", "helper"]);

	const streams = (await run(["agent", "streams"])).stdout;
	expect(streams).toContain(`${mine.name}/scout`);

	// End: claims lose the worker; "no worker" shows while the session has others.
	expect((await run(["agent", "worker", "beat", "scout"])).stdout).toBe(
		"Beat worker scout\n",
	);
	expect((await run(["agent", "worker", "end", "scout"])).stdout).toBe(
		"Ended worker scout\n",
	);
	expect((await run(["ticket", "show", a])).stdout).toMatch(/\) · no worker$/m);
	expect(
		(await json<{ name: string }[]>(["agent", "worker", "ls"])).map(
			(w) => w.name,
		),
	).toEqual(["helper"]);
	expect(
		(await json<{ name: string }[]>(["agent", "worker", "ls", "--all"])).length,
	).toBe(2);

	// --no-worker clears.
	const cleared = await json<TicketDetail>([
		"ticket",
		"claim",
		b,
		"--no-worker",
	]);
	expect(cleared.claim?.worker).toBeNull();
});
