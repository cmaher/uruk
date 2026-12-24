import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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

/** gs: A widget (prio 1), B widget (prio 3, closed), C (prio 0, design); ot: D widget, E widget (closed). */
async function setup() {
	const env = e2e();
	await env.json(["project", "add", "gs"]);
	await env.json(["project", "add", "ot"]);
	const create = async (args: string[]) =>
		(await env.json<TicketDetail>(["ticket", "create", ...args])).id;
	const a = await create(["Alpha widget", "-p", "gs", "--priority", "1"]);
	const b = await create(["Beta widget", "-p", "gs", "--priority", "3"]);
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
	const e = await create(["Epsilon widget", "-p", "ot"]);
	await env.json(["ticket", "close", b]);
	await env.json(["ticket", "close", e]);
	const ids = async (args: string[]) =>
		(await env.json<Page>(["ticket", "list", ...args])).tickets.map(
			(t) => t.id,
		);
	return { ...env, a, b, c, d, e, ids };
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
	expect(first.stderr).toBe("(showing 1-2 of 3)\n");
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
	expect(rest.stderr).toBe("(showing 3-3 of 3)\n");
	const past = await run(["ticket", "list", "-q", "", "--offset", "5"]);
	expect(past).toMatchObject({ code: 0, stderr: "(showing 0 of 3)\n" });
	const all = await run(["ticket", "list", "-q", "", "--limit", "3"]);
	expect(all).toMatchObject({ code: 0, stderr: "" });
	const none = await run(["ticket", "list", "-q", "nomatch"]);
	expect(none).toMatchObject({ code: 0, stderr: "" });
});

test("--view and -q are a real AND: default status, sort override", async () => {
	const { json, a, b, e, ids } = await setup();
	await json(["view", "create", "--name", "widgets", "--query", "widget"]);
	// The view's implicit open/in_progress status still applies.
	expect(await ids(["--view", "widgets", "-q", "status:closed"])).toEqual([]);
	expect(await ids(["--view", "widgets", "-q", "project:gs"])).toEqual([a]);
	// -q's sort: replaces the view's (Recently closed sorts by -updated).
	expect(await ids(["--view", "Recently closed", "-q", "sort:title"])).toEqual([
		b,
		e,
	]);
	expect(await ids(["--view", "Recently closed", "-q", "sort:-title"])).toEqual(
		[e, b],
	);
});

test("view -p refuses a query that already has a project: term", async () => {
	const { run } = await setup();
	const res = await run([
		"view",
		"create",
		"--name",
		"x",
		"--query",
		"project:ot is:ready",
		"-p",
		"gs",
	]);
	expect(res.code).toBe(2);
	expect(res.stderr).toContain("already has a project: term");
	const negated = await run([
		"view",
		"create",
		"--name",
		"y",
		"--query",
		"-project:ot",
		"-p",
		"gs",
	]);
	expect(negated.code).toBe(0);
});

test("a bad view --query is marked in the user's own text", async () => {
	const { run } = await setup();
	const res = await run([
		"view",
		"create",
		"--name",
		"x",
		"--query",
		"is:ready bogus:1",
		"-p",
		"gs",
	]);
	expect(res.code).toBe(1);
	expect(res.stderr).toContain("(at 9-14)");
	expect(res.stderr).toContain("\n  is:ready bogus:1\n           ^^^^^\n");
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

test("-word excludes free-text matches; a lone - is invalid_argument", async () => {
	const { run, a, b, c, d, ids } = await setup();
	expect(await ids(["-q", "project:gs status:all -alpha"])).toEqual([c, b]);
	expect(await ids(["--query=-alpha widget"])).toEqual([d]);
	expect(await ids(["-q", 'widget -"alpha widget" status:all'])).toEqual(
		expect.not.arrayContaining([a]),
	);
	const res = await run(["ticket", "list", "-q", "widget -"]);
	expect(res.code).toBe(1);
	expect(res.stderr).toContain("error[invalid_argument]: invalid query");
	expect(res.stderr).toContain("- must be followed by a word or phrase");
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
		"Epics",
		"Open",
		"Ready",
		"Recently closed",
		"To verify",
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
		"Epics",
		"ours",
		"Open",
		"Ready",
		"Recently closed",
		"To verify",
	]);

	expect((await run(["view", "delete", "ours"])).stdout).toBe(
		`Deleted ${id} (ours)\n`,
	);
	const gone = await run(["view", "show", id]);
	expect(gone.code).toBe(1);
	expect(gone.stderr).toMatch(/^error\[not_found\]/);
});

test("remote mode: -q and --view over TCP", async () => {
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

test("ticket list --help says -q/--view search every project", async () => {
	const { run } = e2e();
	const help = (await run(["ticket", "list", "--help"])).stdout.replace(
		/\s+/g,
		" ",
	);
	expect(help).toContain(
		"searches every project unless it has a project: term",
	);
	expect(help).toContain("a sort: in -q overrides the view's");
});
