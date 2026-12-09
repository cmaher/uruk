import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Project, Repo } from "@uruk/contract";
import { expect, test } from "vitest";
import { useE2e } from "./harness.js";

const e2e = useE2e();

test("project add with --root resolves from a subdirectory", async () => {
	const { dir, json, run } = e2e();
	mkdirSync(join(dir, "gs", "sub"), { recursive: true });
	await json(["project", "add", "gs", "--root", "gs", "--name", "GStation"]);

	const shown = await json<Project>(["project", "show"], {
		cwd: join(dir, "gs", "sub"),
	});
	expect(shown).toMatchObject({ key: "gs", name: "GStation" });

	const text = await run(["project", "show"], { cwd: join(dir, "gs", "sub") });
	expect(text.code).toBe(0);
	expect(text.stdout).toMatch(/^Key: +gs$/m);
});

test("--output json prints the server envelope unchanged; env OUTPUT_FORMAT works", async () => {
	const { run } = e2e();
	const res = await run(["project", "add", "gs", "--output", "json"]);
	const envelope = JSON.parse(res.stdout) as { data: Project };
	expect(Object.keys(envelope)).toEqual(["data"]);
	expect(envelope.data.key).toBe("gs");

	const viaEnv = await run(["project", "list"], {
		env: { OUTPUT_FORMAT: "json" },
	});
	expect((JSON.parse(viaEnv.stdout) as { data: Project[] }).data).toHaveLength(
		1,
	);
});

test("project list, update, rename and text output", async () => {
	const { json, run } = e2e();
	await json(["project", "add", "gs"]);
	await json(["project", "update", "gs", "--name", "G"]);
	const renamed = await json<Project>(["project", "rename", "gs", "gx"]);
	expect(renamed).toMatchObject({ key: "gx", name: "G" });

	const list = await run(["project", "list"]);
	expect(list.stdout).toMatch(/^KEY +NAME +ROOT +ARCHIVED$/m);
	expect(list.stdout).toMatch(/^gx +G$/m);
});

test("project archive and unarchive; list shows every project", async () => {
	const { json, run } = e2e();
	await json(["project", "add", "gs"]);
	await json(["project", "add", "ur"]);
	const archived = await json<Project>(["project", "archive", "gs"]);
	expect(archived.archived_at).toEqual(expect.any(String));
	const listed = await json<Project[]>(["project", "list"]);
	expect(listed.map((p) => [p.key, p.archived_at])).toEqual([
		["gs", archived.archived_at],
		["ur", null],
	]);
	const text = await run(["project", "list"]);
	expect(text.stdout).toMatch(
		new RegExp(`^gs +gs +${archived.archived_at?.slice(0, 10)}$`, "m"),
	);
	expect(text.stdout).toMatch(/^ur +ur$/m);
	const shown = await run(["project", "unarchive", "gs"]);
	expect(shown.stdout).toBe("Unarchived project gs\n");
	expect(
		(await json<Project>(["project", "show", "gs"])).archived_at,
	).toBeNull();
});

test("unscoped queries skip archived projects; naming one or -p includes it", async () => {
	const { json } = e2e();
	await json(["project", "add", "gs"]);
	await json(["project", "add", "ur"]);
	await json(["ticket", "create", "a", "-p", "gs"]);
	await json(["ticket", "create", "b", "-p", "ur"]);
	await json(["project", "archive", "ur"]);
	const ids = async (args: string[]) =>
		(await json<{ id: string }[]>(["ticket", "list", ...args])).map(
			(t) => t.id,
		);
	const queried = async (q: string) =>
		(
			await json<{ tickets: { id: string }[] }>(["ticket", "list", "-q", q])
		).tickets.map((t) => t.id);
	expect(await queried("status:open")).toEqual(["gs-1"]);
	expect(await queried("project:ur")).toEqual(["ur-1"]);
	expect(await ids(["-p", "ur"])).toEqual(["ur-1"]);
	expect(await ids(["--all"])).toEqual(["gs-1", "ur-1"]);
});

test("project delete needs an archived project and --confirm <key>", async () => {
	const { json, run } = e2e();
	await json(["project", "add", "gs"]);
	await json(["ticket", "create", "a", "-p", "gs"]);
	const active = await run(["project", "delete", "gs", "--confirm", "gs"]);
	expect(active.code).toBe(1);
	expect(active.stderr).toMatch(/archive it first/);
	await json(["project", "archive", "gs"]);

	for (const args of [[], ["--confirm", "ur"]]) {
		const dry = await run(["project", "delete", "gs", ...args]);
		expect(dry.code).toBe(2);
		expect(dry.stdout).toMatch(/^Would delete project gs: 1 tickets, /);
		expect(dry.stderr).toMatch(/--confirm gs/);
	}
	expect(await json<Project[]>(["project", "list"])).toHaveLength(1);

	const done = await run([
		"project",
		"delete",
		"gs",
		"--confirm",
		"gs",
		"--output",
		"json",
	]);
	expect(done.code).toBe(0);
	expect(JSON.parse(done.stdout).data).toMatchObject({ key: "gs", tickets: 1 });
	expect(await json<Project[]>(["project", "list"])).toEqual([]);
});

test("repo add/list/remove default the project from the cwd", async () => {
	const { dir, json } = e2e();
	mkdirSync(join(dir, "app"), { recursive: true });
	await json(["project", "add", "gs", "--root", "."]);
	await json(["repo", "add", "app"]);
	await json(["repo", "add", "lib", "--path", "libs/lib", "-p", "gs"]);

	const repos = await json<Repo[]>(["repo", "list"]);
	expect(repos.map((r) => r.name)).toEqual(["app", "lib"]);

	const resolved = await json<Project>(["project", "show"], {
		cwd: join(dir, "app"),
	});
	expect(resolved).toMatchObject({ key: "gs" });

	await json(["repo", "remove", "lib"]);
	expect(await json<Repo[]>(["repo", "list", "-p", "gs"])).toHaveLength(1);
});

test("server error exits 1 with error[<code>]", async () => {
	const { run } = e2e();
	const res = await run(["project", "show", "nope"]);
	expect(res.code).toBe(1);
	expect(res.stderr).toMatch(/^error\[not_found\]: /);
	expect(res.stdout).toBe("");
});

test("no project for the cwd is a usage error naming the cwd and the fix", async () => {
	const { dir, run } = e2e();
	const res = await run(["repo", "list"]);
	expect(res.code).toBe(2);
	expect(res.stderr).toContain(`no project for ${dir}`);
	expect(res.stderr).toContain("uruk project add <key> --root <dir>");
});

test("usage errors exit 2", async () => {
	const { run } = e2e();
	expect((await run(["project", "add"])).code).toBe(2);
	expect((await run(["bogus"])).code).toBe(2);
	expect((await run(["project", "list", "--output", "yaml"])).code).toBe(2);
});

test("server down exits 3 with the start hint", async () => {
	const { run, stop } = e2e();
	await stop();
	const res = await run(["project", "list"]);
	expect(res.code).toBe(3);
	expect(res.stderr).toContain("uruk-server not running at");
	expect(res.stderr).toContain("start it with `uruk server`");
});

test("--describe prints the command schema without contacting the server", async () => {
	const { run, stop } = e2e();
	await stop();
	const res = await run(["project", "add", "--describe"]);
	expect(res.code).toBe(0);
	const schema = JSON.parse(res.stdout) as {
		name: string;
		args: { name: string }[];
		options: { name: string }[];
	};
	expect(schema.name).toBe("uruk project add");
	expect(schema.args.map((a) => a.name)).toEqual(["key"]);
	expect(schema.options.map((o) => o.name)).toEqual(
		expect.arrayContaining(["root", "name", "output"]),
	);
});
