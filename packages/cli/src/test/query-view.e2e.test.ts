import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TicketDetail, TicketListItem } from "@uruk/contract";
import { loadConfig, startServer } from "@uruk/server";
import { expect, test } from "vitest";
import { spawnBin, useE2e } from "./harness.js";

const e2e = useE2e();

interface Page {
	tickets: TicketListItem[];
	total: number;
}

interface View {
	id: string;
	name: string;
	query: string;
	columns: string[];
}

/** Project gs with tickets A (prio 1), B (prio 3, closed), C (prio 0, type design); project ot with D. */
async function setup() {
	const env = e2e();
	await env.json(["project", "add", "gs"]);
	await env.json(["project", "add", "ot"]);
	const create = async (args: string[]) =>
		(await env.json<TicketDetail>(["ticket", "create", ...args])).id;
	const a = await create(["Alpha widget", "-p", "gs", "--priority", "1"]);
	const b = await create(["Beta", "-p", "gs", "--priority", "3"]);
	const c = await create([
		"Gamma",
		"-p",
		"gs",
		"--priority",
		"0",
		"--type",
		"design",
	]);
	const d = await create(["Delta widget", "-p", "ot"]);
	await env.json(["ticket", "close", b]);
	const ids = async (args: string[]) =>
		(await env.json<Page>(["ticket", "list", ...args])).tickets.map(
			(t) => t.id,
		);
	return { ...env, a, b, c, d, ids };
}

test("-q filters with the query language; JSON is {tickets,total}", async () => {
	const { json, run, a, b, c, d, ids } = await setup();
	expect(await ids(["-q", "project:gs"])).toEqual([c, a]);
	expect(await ids(["-q", "project:gs status:all"])).toEqual([c, a, b]);
	expect(await ids(["-q", "widget"])).toEqual([a, d]);
	expect(await ids(["-q", "type:design"])).toEqual([c]);
	expect(await json(["ticket", "list", "-q", "prio:<=1 project:gs"])).toEqual({
		tickets: [
			expect.objectContaining({ id: c }),
			expect.objectContaining({ id: a }),
		],
		total: 2,
	});
	const text = await run(["ticket", "list", "-q", "project:gs"]);
	expect(text).toMatchObject({ code: 0, stderr: "" });
	expect(text.stdout).toMatch(
		new RegExp(`^${c} +design +open +0 +Gamma$`, "m"),
	);
	expect(text.stdout).toContain("2 ticket(s)");
});

test("--limit/--offset page the results and report the total on stderr", async () => {
	const { run, a, c, d } = await setup();
	const first = await run(["ticket", "list", "-q", "", "--limit", "2"]);
	expect(first.code).toBe(0);
	expect(first.stdout).toContain("2 ticket(s)");
	expect(first.stdout).toContain(c);
	expect(first.stdout).toContain(a);
	expect(first.stderr).toBe("(showing 2 of 3)\n");
	const rest = await run([
		"--output",
		"json",
		"ticket",
		"list",
		"-q",
		"",
		"--limit",
		"2",
		"--offset",
		"2",
	]);
	expect(JSON.parse(rest.stdout).data).toMatchObject({
		tickets: [{ id: d }],
		total: 3,
	});
	expect(rest.stderr).toBe("(showing 1 of 3)\n");
});

test("--view by name and by V-n, ANDed with -q", async () => {
	const { json, run, a, c, ids } = await setup();
	const view = await json<View>([
		"view",
		"create",
		"--name",
		"gs open",
		"--query",
		"project:gs",
	]);
	expect(await ids(["--view", "gs open"])).toEqual([c, a]);
	expect(await ids(["--view", view.id])).toEqual([c, a]);
	expect(await ids(["--view", view.id, "-q", "type:task"])).toEqual([a]);
	const missing = await run(["ticket", "list", "--view", "nope"]);
	expect(missing.code).toBe(1);
	expect(missing.stderr).toMatch(/^error\[not_found\]: view nope not found/);
});

test("a bad query is exit 1 with the parse error and a span marker", async () => {
	const { run } = await setup();
	const res = await run(["ticket", "list", "-q", "status:open bogus:1"]);
	expect(res.code).toBe(1);
	expect(res.stderr).toContain("error[invalid_argument]: invalid query");
	expect(res.stderr).toContain("(at 12-17)");
	expect(res.stderr).toContain(
		"\n  status:open bogus:1\n              ^^^^^\n",
	);
});

test.each([
	[["-q", "x", "--status", "open"], "--status"],
	[["--view", "Open", "-p", "gs"], "--project"],
	[["-q", "x", "--all", "--children"], "--all, --children"],
	[["--limit", "5"], "--limit and --offset need -q or --view"],
])("mixing flags is exit 2: %j", async (args, message) => {
	const { run } = await setup();
	const res = await run(["ticket", "list", ...args]);
	expect(res.code).toBe(2);
	expect(res.stderr).toContain(message);
});

test("view list, show, create, update, delete, rank", async () => {
	const { json, run } = await setup();
	const seeded = await json<View[]>(["view", "list"]);
	expect(seeded.map((v) => v.name)).toEqual([
		"Open",
		"Ready",
		"Recently closed",
	]);

	const created = await run([
		"view",
		"create",
		"--name",
		"mine",
		"--query",
		"is:ready",
		"--columns",
		"id,title",
		"-p",
		"gs,ot",
	]);
	expect(created.code).toBe(0);
	const id = created.stdout.match(/^Created (V-\d+)$/m)?.[1] as string;
	const view = await json<View>(["view", "show", id]);
	expect(view).toMatchObject({
		name: "mine",
		query: "project:gs,ot is:ready",
		columns: ["id", "title"],
	});
	const shown = await run(["view", "show", "mine"]);
	expect(shown.stdout).toMatch(/^Query: +project:gs,ot is:ready$/m);
	expect(shown.stdout).toMatch(/^Columns: +id, title$/m);

	expect((await run(["view", "list"])).stdout).toMatch(
		new RegExp(`^${id} +mine +project:gs,ot is:ready$`, "m"),
	);

	const renamed = await run([
		"view",
		"update",
		id,
		"--name",
		"ours",
		"--query",
		"prio:0",
	]);
	expect(renamed.stdout).toBe(`Updated ${id}\n`);
	expect(await json<View>(["view", "show", id])).toMatchObject({
		name: "ours",
		query: "prio:0",
	});
	const noop = await run(["view", "update", id]);
	expect(noop.code).toBe(2);
	const projectOnly = await run(["view", "update", id, "-p", "gs"]);
	expect(projectOnly.code).toBe(2);
	expect(projectOnly.stderr).toContain("--project needs --query");
	const badQuery = await run(["view", "update", id, "--query", "bogus:1"]);
	expect(badQuery.code).toBe(1);
	expect(badQuery.stderr).toContain("error[invalid_argument]");

	expect((await run(["view", "rank", id, "--before", "Open"])).stdout).toBe(
		`Ranked ${id}\n`,
	);
	expect((await json<View[]>(["view", "list"])).map((v) => v.name)).toEqual([
		"ours",
		"Open",
		"Ready",
		"Recently closed",
	]);

	expect((await run(["view", "delete", "ours"])).stdout).toBe(
		`Deleted ${id} (ours)\n`,
	);
	const gone = await run(["view", "show", id]);
	expect(gone.code).toBe(1);
	expect(gone.stderr).toMatch(/^error\[not_found\]/);
});

test("remote mode: -q and --view over TCP with the bearer token", async () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "uruk-qv-")));
	const home = join(root, "home");
	const server = await startServer(
		{ ...loadConfig({ URUK_HOME: home }), httpPort: 0 },
		{ handleSignals: false },
	);
	try {
		const remoteHome = join(root, "remote");
		mkdirSync(remoteHome);
		const env = {
			URUK_HOME: remoteHome,
			URUK_URL: server.httpUrl as string,
			URUK_TOKEN: readFileSync(join(home, "token"), "utf8").trim(),
		};
		const run = (args: string[]) =>
			spawnBin(["--output", "json", ...args], { cwd: root, env });
		expect((await run(["project", "add", "gs"])).code).toBe(0);
		const created = await run(["ticket", "create", "Remote one", "-p", "gs"]);
		const id = JSON.parse(created.stdout).data.id as string;
		const listed = await run(["ticket", "list", "-q", "project:gs remote"]);
		expect(listed.code).toBe(0);
		expect(JSON.parse(listed.stdout).data).toMatchObject({
			tickets: [{ id }],
			total: 1,
		});
		const viewed = await run(["ticket", "list", "--view", "Open"]);
		expect(JSON.parse(viewed.stdout).data.total).toBe(1);
		expect((await run(["view", "list"])).code).toBe(0);
	} finally {
		await server.close();
		rmSync(root, { recursive: true, force: true });
	}
});
