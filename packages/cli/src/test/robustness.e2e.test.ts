import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type {
	Feature,
	Project,
	TicketDetail,
	TicketListItem,
} from "@uruk/contract";
import { afterEach, expect, test } from "vitest";
import type { CommandSchema } from "../describe.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

const servers: Server[] = [];
const conns: Socket[] = [];
afterEach(async () => {
	for (const conn of conns.splice(0)) conn.destroy();
	await Promise.all(
		servers.splice(0).map((s) => new Promise((r) => s.close(r))),
	);
});

/** A socket that accepts connections and never answers, in its own URUK_HOME. */
async function silentHome(
	dir: string,
): Promise<{ home: string; socket: string }> {
	const home = join(dir, "silent");
	mkdirSync(home);
	const socket = join(home, "server.sock");
	// Sockets are destroyed by hand: close() waits for open connections.
	const server = createServer((conn) => conns.push(conn));
	servers.push(server);
	await new Promise<void>((r) => server.listen(socket, r));
	return { home, socket };
}

function rawGet(socketPath: string, path: string): Promise<string> {
	return new Promise((resolve, reject) => {
		request({ socketPath, path }, (res) => {
			let text = "";
			res.on("data", (chunk) => {
				text += chunk;
			});
			res.on("end", () => resolve(text));
		})
			.on("error", reject)
			.end();
	});
}

test("a closed stdout (| head) exits 0 without a stack trace", async () => {
	const { run } = e2e();
	const res = await run(["ticket", "--describe"], { closeStdout: true });
	expect(res.stderr).toBe("");
	expect(res.code).toBe(0);
});

test("list --tree shows the root and every descendant, closed ones too", async () => {
	const { json } = e2e();
	await json(["project", "add", "gs"]);
	const epic = (await json<TicketDetail>(["ticket", "create", "E", "-p", "gs"]))
		.id;
	const done = (
		await json<TicketDetail>([
			"ticket",
			"create",
			"D",
			"-p",
			"gs",
			"--parent",
			epic,
		])
	).id;
	await json(["ticket", "close", done]);
	const tree = await json<TicketListItem[]>(["ticket", "list", "--tree", epic]);
	expect(tree.map((t) => t.id)).toEqual([epic, done]);
	const open = await json<TicketListItem[]>([
		"ticket",
		"list",
		"--tree",
		epic,
		"--status",
		"open",
	]);
	expect(open.map((t) => t.id)).toEqual([epic]);
});

test("list --feature includes child tickets, open by default", async () => {
	const { json } = e2e();
	await json(["project", "add", "gs"]);
	const f = (await json<Feature>(["feature", "create", "F"])).id;
	const parent = (
		await json<TicketDetail>(["ticket", "create", "P", "-p", "gs"])
	).id;
	const child = (
		await json<TicketDetail>([
			"ticket",
			"create",
			"C",
			"-p",
			"gs",
			"--parent",
			parent,
			"--feature",
			f,
		])
	).id;
	const closed = (
		await json<TicketDetail>([
			"ticket",
			"create",
			"X",
			"-p",
			"gs",
			"--feature",
			f,
		])
	).id;
	await json(["ticket", "close", closed]);
	const listed = await json<TicketListItem[]>([
		"ticket",
		"list",
		"--feature",
		f,
	]);
	expect(listed.map((t) => t.id)).toEqual([child]);
});

test("--describe skips option values and rejects unknown subcommands", async () => {
	const { run } = e2e();
	for (const output of [["--output", "json"], ["--output=json"]]) {
		const res = await run([...output, "ticket", "list", "--describe"]);
		expect(res.code).toBe(0);
		expect((JSON.parse(res.stdout) as CommandSchema).name).toBe(
			"uruk ticket list",
		);
	}
	const bogus = await run(["ticket", "bogus", "--describe"]);
	expect(bogus.code).toBe(2);
	expect(bogus.stderr).toContain("unknown command 'bogus'");
});

test("--describe reports the default of a lone negated flag", async () => {
	const { run } = e2e();
	const schema = JSON.parse(
		(await run(["ticket", "move", "--describe"])).stdout,
	) as CommandSchema;
	expect(schema.options.find((o) => o.name === "children")?.default).toBe(true);
	const update = JSON.parse(
		(await run(["ticket", "update", "--describe"])).stdout,
	) as CommandSchema;
	expect(
		update.options.find((o) => o.flags === "--no-repo"),
	).not.toHaveProperty("default");
});

test("bad config: --help and --describe still work; commands exit 2", async () => {
	const { dir, run } = e2e();
	const home = join(dir, "bad");
	mkdirSync(home);
	writeFileSync(join(home, "config.toml"), "socket_path = [");
	const env = { URUK_HOME: home };
	const help = await run(["project", "--help"], { env });
	expect(help.code).toBe(0);
	expect((await run(["project", "list", "--describe"], { env })).code).toBe(0);
	const list = await run(["project", "list"], { env });
	expect(list.code).toBe(2);
	expect(list.stderr).toContain("invalid config");
});

test("connection errors exit 3 with the underlying reason", async () => {
	const { dir, run } = e2e();
	const { home, socket } = await silentHome(dir);
	chmodSync(socket, 0);
	const res = await run(["project", "list"], { env: { URUK_HOME: home } });
	expect(res.code).toBe(3);
	expect(res.stderr).toContain("not reachable");
	expect(res.stderr).toMatch(/EACCES|permission denied/i);
});

test("a server that never answers times out with exit 3", async () => {
	const { dir, run } = e2e();
	const { home } = await silentHome(dir);
	const res = await run(["project", "list"], {
		env: { URUK_HOME: home, URUK_TIMEOUT_MS: "200" },
	});
	expect(res.code).toBe(3);
	expect(res.stderr).toContain("uruk-server did not respond within 0.2s");
	const bad = await run(["project", "list"], {
		env: { URUK_HOME: home, URUK_TIMEOUT_MS: "soon" },
	});
	expect(bad.code).toBe(2);
});

test("--type c is an alias for task", async () => {
	const { json } = e2e();
	await json(["project", "add", "gs"]);
	const t = await json<TicketDetail>([
		"ticket",
		"create",
		"T",
		"-p",
		"gs",
		"--type",
		"c",
	]);
	expect(t.type).toBe("task");
});

test("set and clear flags together are a usage error", async () => {
	const { json, run } = e2e();
	await json(["project", "add", "gs"]);
	await json(["repo", "add", "app", "-p", "gs"]);
	const t = (await json<TicketDetail>(["ticket", "create", "T", "-p", "gs"]))
		.id;
	const f = (await json<Feature>(["feature", "create", "F"])).id;
	const cases = [
		["ticket", "update", t, "--repo", "app", "--no-repo"],
		["ticket", "update", t, "--no-feature", "--feature", f],
		["ticket", "update", t, "--branch", "b", "--no-branch"],
		["ticket", "update", t, "--parent", t, "--unparent"],
		["project", "update", "gs", "--root", ".", "--no-root"],
		["feature", "update", f, "--roadmap", "R-1", "--no-roadmap"],
		["roadmap", "update", "R-1", "--parent", "R-2", "--unparent"],
	];
	for (const args of cases) {
		const res = await run(args);
		expect(res.code, args.join(" ")).toBe(2);
		expect(res.stderr).toContain("mutually exclusive");
	}
	expect((await json<TicketDetail>(["ticket", "show", t])).repo).toBeNull();
});

test("--output is listed in every subcommand's help", async () => {
	const { run } = e2e();
	for (const args of [
		["ticket", "list", "--help"],
		["project", "add", "--help"],
	]) {
		expect((await run(args)).stdout).toContain("--output <format>");
	}
});

test("create --parent outside any project root uses the parent's project", async () => {
	const { json } = e2e();
	await json(["project", "add", "gs"]);
	const parent = (
		await json<TicketDetail>(["ticket", "create", "P", "-p", "gs"])
	).id;
	const kid = await json<TicketDetail>([
		"ticket",
		"create",
		"K",
		"--parent",
		parent,
	]);
	expect(kid.project).toBe("gs");
	expect(kid.parent).toBe(parent);
});

test("empty values and no-op updates are usage errors", async () => {
	const { json, run } = e2e();
	await json(["project", "add", "gs"]);
	const t = (await json<TicketDetail>(["ticket", "create", "T", "-p", "gs"]))
		.id;
	const f = (await json<Feature>(["feature", "create", "F"])).id;
	const r = (await json<{ id: string }>(["roadmap", "create", "R"])).id;
	for (const args of [
		["ticket", "show", ""],
		["ticket", "set-meta", t, "", "v"],
		["ticket", "list", "-p", "gs", "--status", ""],
		["feature", "list", "--status", ""],
	]) {
		const res = await run(args);
		expect(res.code, JSON.stringify(args)).toBe(2);
	}
	for (const args of [
		["ticket", "update", t],
		["ticket", "update", t, "--force"],
		["project", "update", "gs"],
		["feature", "update", f],
		["roadmap", "update", r],
	]) {
		const res = await run(args);
		expect(res.code, args.join(" ")).toBe(2);
		expect(res.stderr).toContain("nothing to update");
	}
	const empty = await json<TicketDetail>(["ticket", "set-meta", t, "k", ""]);
	expect(empty.meta).toEqual({ k: "" });
});

test("an invalid OUTPUT_FORMAT is a usage error before any request", async () => {
	const { json, run } = e2e();
	const res = await run(["project", "add", "gs"], {
		env: { OUTPUT_FORMAT: "yaml" },
	});
	expect(res.code).toBe(2);
	expect(res.stderr).toContain("invalid OUTPUT_FORMAT 'yaml'");
	expect(await json<Project[]>(["project", "list"])).toEqual([]);
});

test("--output json is byte-for-byte the server's response body", async () => {
	const { json, run, socketPath } = e2e();
	await json(["project", "add", "gs", "--name", "G"]);
	const body = await rawGet(socketPath, "/api/projects/gs");
	const res = await run(["--output", "json", "project", "show", "gs"]);
	expect(res.stdout).toBe(`${body}\n`);
});
