import {
	routes,
	type StreamsResponse,
	type TicketDetail,
} from "@uruk/contract";
import { expect, test } from "vitest";
import { Client } from "../client.js";
import { SocketTransport } from "../transport.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

test("agent streams: tree, --mermaid, -p and JSON", async () => {
	const { json, run, socketPath } = e2e();
	const client = new Client(new SocketTransport(socketPath));
	expect((await run(["agent", "streams"])).stdout).toBe(
		"No work streams in flight.\n",
	);
	await json(["project", "add", "gs"]);
	const create = async (title: string, parent?: string) =>
		(
			await json<TicketDetail>([
				"ticket",
				"create",
				title,
				"-p",
				"gs",
				...(parent ? ["--parent", parent] : []),
			])
		).id;
	const epic = await create("Epic");
	const a = await create("Working", epic);
	const b = await create('Waits "here"', epic);
	await json(["ticket", "add-block", b, a]);
	const { data: session } = await client.call(routes.registerSession, {
		body: {
			harness: "claude",
			harness_session_id: "s",
			host: "elsewhere",
			pid: 4242,
			cwd: "/w",
		},
	});
	const { data: idle } = await client.call(routes.registerSession, {
		body: {
			harness: "codex",
			harness_session_id: "t",
			host: "elsewhere",
			pid: 4343,
			cwd: "/w",
		},
	});
	await client.call(routes.claimTicket, {
		params: { ref: a },
		body: { session_id: session.id },
	});
	await client.call(routes.updateTicket, {
		params: { ref: a },
		body: { status: "in_progress" },
	});

	expect((await run(["agent", "streams"])).stdout).toBe(
		[
			`○ ${epic} Epic [ready]`,
			`  ▶ ${a} Working [in_progress] · ${session.name}`,
			`  ✗ ${b} Waits "here" [blocked]`,
			"",
			`Idle: ${idle.name}`,
			"",
		].join("\n"),
	);

	const mermaid = (await run(["agent", "streams", "--mermaid"])).stdout;
	expect(mermaid).toMatch(
		/^flowchart LR\n {2}subgraph t_gs_1\["gs-1 Epic"\]$/m,
	);
	expect(mermaid).toContain(`t_gs_3["gs-3 Waits #quot;here#quot;"]`);
	expect(mermaid).toContain("t_gs_2 --> t_gs_3");

	const data = await json<StreamsResponse>(["agent", "streams", "-p", "gs"]);
	expect(data.streams.map((s) => s.root)).toEqual([epic]);
	// Neither session works in a gs repo.
	expect(data.idle).toEqual([]);

	const missing = await run(["agent", "streams", "-p", "nope"]);
	expect(missing.code).toBe(1);
	expect(missing.stderr).toContain("error[not_found]");
});
