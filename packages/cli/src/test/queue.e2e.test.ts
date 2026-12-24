import {
	type AgentSession,
	type QueueItem,
	type QueueNext,
	routes,
	type TicketDetail,
} from "@uruk/contract";
import { expect, test } from "vitest";
import { Client } from "../client.js";
import { localHost } from "../session.js";
import { SocketTransport } from "../transport.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

async function setup() {
	const { json } = e2e();
	await json(["project", "add", "gs"]);
	const make = async (title: string, extra: string[] = []) =>
		(
			await json<TicketDetail>([
				"ticket",
				"create",
				title,
				"-p",
				"gs",
				...extra,
			])
		).id;
	return { make, json, run: e2e().run };
}

const ids = (items: { id: string }[]) => items.map((i) => i.id);

test("add, placement, list, move, remove and queues", async () => {
	const { make, json, run } = await setup();
	const [a, b, c, d] = [
		await make("A"),
		await make("B"),
		await make("C"),
		await make("D"),
	];
	const added = await run(["queue", "add", a, b]);
	expect(added.stdout).toBe(`Added ${a}, ${b} to queue main.\n`);
	await json(["queue", "add", c, "--first"]);
	await json(["queue", "add", d, "--after", a]);
	expect(ids(await json<QueueItem[]>(["queue", "list"]))).toEqual([c, a, d, b]);

	await json(["queue", "move", b, "--before", c]);
	expect(ids(await json<QueueItem[]>(["queue", "ls"]))).toEqual([b, c, a, d]);
	await json(["queue", "move", b, "--first"]);
	await json(["queue", "move", b, "--after", d]);
	expect(ids(await json<QueueItem[]>(["queue", "list"]))).toEqual([c, a, d, b]);

	const text = await run(["queue", "list"]);
	expect(text.stdout.split("\n")[0]).toMatch(
		/^POS +ID +STATUS +READY +BLOCKED +WORKING +VERIFY +TITLE$/,
	);
	expect(text.stdout).toContain(`1    ${c}`);

	await json(["queue", "add", a, "--queue", "side"]);
	expect(await json(["queue", "queues"])).toEqual([
		{ name: "main", items: 4 },
		{ name: "side", items: 1 },
	]);
	expect((await run(["queue", "queues"])).stdout).toMatch(/^NAME +ITEMS\n/);

	const removed = await run(["queue", "rm", c, a]);
	expect(removed.stdout).toBe(`Removed ${c}, ${a} from queue main.\n`);
	expect(ids(await json<QueueItem[]>(["queue", "list"]))).toEqual([d, b]);
	await json(["queue", "remove", d, b]);
	expect((await run(["queue", "list"])).stdout).toBe("Queue main is empty.\n");
});

test("JSON output is the server body byte for byte", async () => {
	const { make, run } = await setup();
	const a = await make("A");
	const res = await run(["--output", "json", "queue", "add", a]);
	expect(res.code).toBe(0);
	const raw = (await run(["--output", "json", "queue", "list"])).stdout;
	const body = await fetchBody(`/api/queues/main`);
	expect(raw).toBe(`${body}\n`);
});

async function fetchBody(path: string): Promise<string> {
	const { request } = await import("node:http");
	return new Promise((resolve, reject) => {
		const req = request(
			{ socketPath: e2e().socketPath, path, headers: { host: "uruk" } },
			(res) => {
				let text = "";
				res.on("data", (chunk) => {
					text += chunk;
				});
				res.on("end", () => resolve(text));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

test("next: ready leaves, skipped reasons, nothing ready", async () => {
	const { make, json, run } = await setup();
	const epic = await make("Epic one");
	const leaf = await make("Leaf", ["--parent", epic]);
	const blocker = await make("Blocker");
	const gated = await make("Gated");
	await json(["ticket", "add-block", gated, blocker]);
	const verify = await make("Verify me");
	await json(["ticket", "update", verify, "--status", "to_verify"]);
	await json(["queue", "add", verify, gated, epic]);

	const next = await json<QueueNext>(["queue", "next"]);
	expect(next.item?.id).toBe(epic);
	expect(ids(next.ready)).toEqual([leaf]);
	expect(ids(next.skipped)).toEqual([verify, gated]);

	const text = (await run(["queue", "next"])).stdout;
	expect(text).toContain(`Next in main: ${epic} Epic one`);
	expect(text).toContain(`${leaf}`);
	expect(text).toContain("Skipped:");
	expect(text).toContain(`  ${verify} Verify me — 1 to_verify`);
	expect(text).toContain(`  ${gated} Gated — 1 blocked`);

	await json(["queue", "remove", epic]);
	const none = (await run(["queue", "next"])).stdout;
	expect(none).toContain("Nothing ready in queue main.");
	expect(none).toContain("Skipped:");
	expect((await run(["queue", "next", "--queue", "empty"])).stdout).toBe(
		"Nothing ready in queue empty.\n",
	);
});

test("an epic whose leaves are all closed is skipped as all done", async () => {
	const { make, json, run } = await setup();
	const epic = await make("Epic");
	const leaf = await make("Leaf", ["--parent", epic]);
	await json(["ticket", "close", leaf]);
	await json(["queue", "add", epic]);
	expect((await run(["queue", "next"])).stdout).toContain(
		`${epic} Epic — all done, close it?`,
	);
});

test("usage errors exit 2; server errors exit 1", async () => {
	const { make, json, run } = await setup();
	const a = await make("A");
	const b = await make("B");
	await json(["queue", "add", a]);
	for (const args of [
		["queue", "add", b, "--first", "--after", a],
		["queue", "add", b, "--before", a, "--after", a],
		["queue", "move", a],
		["queue", "move", a, "--first", "--before", b],
		["queue", "add"],
	]) {
		expect((await run(args)).code, args.join(" ")).toBe(2);
	}
	const dup = await run(["queue", "add", a]);
	expect(dup.code).toBe(1);
	expect(dup.stderr).toContain("error[conflict]");
	expect((await run(["queue", "rm", b])).stderr).toContain("error[not_found]");
	expect(
		(await run(["queue", "add", b, "--queue", "Bad Name"])).stderr,
	).toContain("error[invalid_argument]");
	expect((await run(["queue", "add", "gs-99"])).stderr).toContain(
		"error[not_found]",
	);
	await json(["ticket", "close", b]);
	expect((await run(["queue", "add", b])).stderr).toContain(
		"error[invalid_argument]",
	);
});

async function register(client: Client, id: string, pid: number) {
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

test("use binds the calling session; its queue is the default; session names address another agent's queue and mail it", async () => {
	const { make, json, run } = await setup();
	const client = new Client(new SocketTransport(e2e().socketPath));
	const a = await make("A");
	const b = await make("B");

	// A plain shell is not a session.
	expect((await run(["queue", "use", "mine"])).code).toBe(2);

	const me = await register(client, "me", process.pid);
	const other = await register(client, "other", 999_999);
	await client.call(routes.bindSessionQueue, {
		params: { id: String(other.id) },
		body: { queue: "theirs" },
	});

	expect((await run(["queue", "use"])).code).toBe(2);
	expect((await run(["queue", "use", "x", "--none"])).code).toBe(2);
	expect((await run(["queue", "use", "mine"])).stdout).toBe(
		`Session ${me.name} now uses queue mine.\n`,
	);
	const agents = await json<AgentSession[]>(["agent", "ls"]);
	expect(agents.map((s) => s.queue)).toEqual(["mine", "theirs"]);
	expect((await run(["agent", "ls"])).stdout).toMatch(
		/SESSION +LAST SEEN +WHERE +QUEUE +HOLDS/,
	);

	// Default queue is the bound one.
	await json(["queue", "add", a]);
	expect(
		ids(await json<QueueItem[]>(["queue", "list", "--queue", "mine"])),
	).toEqual([a]);
	expect(await json(["queue", "queues"])).toEqual([{ name: "mine", items: 1 }]);
	expect(ids((await json<QueueNext>(["queue", "next"])).ready)).toEqual([a]);

	// Another agent's queue by session name: mails it, naming the sender.
	expect((await run(["queue", "add", b, "--queue", other.name])).stdout).toBe(
		`Added ${b} to queue theirs (${other.name}'s queue).\n`,
	);
	await json(["queue", "remove", b, "--queue", other.name]);
	await json(["queue", "add", b, "--queue", other.name]);
	expect(
		(await run(["queue", "list", "--queue", other.name])).stdout,
	).toContain("1    ");
	expect(
		(await run(["--output", "json", "queue", "add", a, "--queue", "x"])).stdout,
	).not.toContain("queue x");
	await json(["queue", "remove", a, "--queue", "x"]);
	// A bound session's default queue is named with its session.
	expect((await run(["queue", "move", a, "--first"])).stdout).toBe(
		`Moved ${a} in queue mine (${me.name}'s queue).\n`,
	);
	expect(
		ids(await json<QueueItem[]>(["queue", "list", "--queue", other.name])),
	).toEqual([b]);
	const inbox = await client.call(routes.sessionInbox, {
		params: { id: String(other.id) },
	});
	const mail = `${b} added to your queue theirs by ${me.name}`;
	expect(inbox.data.map((m) => m.body)).toEqual([mail, mail]);

	// Unbinding falls back to main.
	expect((await run(["queue", "use", "--none"])).stdout).toBe(
		`Session ${me.name} is no longer bound to a queue.\n`,
	);
	expect(await json<QueueItem[]>(["queue", "list"])).toEqual([]);
});

test("help text, invalid queue message and remove partial failure", async () => {
	const { make, json, run } = await setup();
	const help = (await run(["queue", "add", "--help"])).stdout.replace(
		/\s+/g,
		" ",
	);
	expect(help).toContain(
		"queue name or session name (default: the calling session's queue, else main)",
	);
	expect((await run(["queue", "queues", "--help"])).stdout).not.toContain(
		"--queue",
	);
	expect((await run(["queue", "use", "--help"])).stdout).not.toContain(
		"--queue",
	);
	expect(
		(await run(["queue", "remove", "--help"])).stdout.replace(/\s+/g, " "),
	).toContain("stops at the first failure");

	const bad = await run(["queue", "list", "--queue", "nosuchsession#1"]);
	expect(bad.code).toBe(1);
	expect(bad.stderr).toContain(
		"error[invalid_argument]: invalid queue: nosuchsession#1 (a queue name: lowercase letters, digits and -, or a session name <harness>@<host>#<id>)",
	);

	const [a, b, c] = [await make("A"), await make("B"), await make("C")];
	await json(["queue", "add", a, b]);
	const partial = await run(["queue", "remove", a, c, b]);
	expect(partial.code).toBe(1);
	expect(partial.stderr).toContain(`removed: ${a}`);
	expect(partial.stderr).toContain("error[not_found]");
	expect(ids(await json<QueueItem[]>(["queue", "list"]))).toEqual([b]);
	const first = await run(["queue", "remove", c]);
	expect(first.stderr).not.toContain("removed:");
});
