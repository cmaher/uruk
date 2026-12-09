import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@uruk/contract";
import { expect, test } from "vitest";
import { bareRemote, gitEnv, gitIn, write } from "./git-fixture.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

interface Step {
	step: string;
	status: string;
	note?: string;
}

function setup(extraEnv: NodeJS.ProcessEnv = {}) {
	const t = e2e();
	const env = { ...gitEnv(t.dir), ...extraEnv };
	const run = (args: string[]) => t.run(args, { env });
	const json = async <T>(args: string[]): Promise<T> => {
		const res = await run(["--output", "json", ...args]);
		expect(res.stderr, `uruk ${args.join(" ")}`).toBe("");
		expect(res.code).toBe(0);
		return (JSON.parse(res.stdout) as { data: T }).data;
	};
	return { dir: t.dir, env, run, json, git: gitIn(env) };
}

const statuses = (steps: Step[]) =>
	Object.fromEntries(steps.map((s) => [s.step, s.status]));

test("init sets up repo, project and brain section; a re-run changes nothing", async () => {
	const { dir, env, run, json, git } = setup();
	const remote = bareRemote(dir, env, {
		"CLAUDE.md": "# brain\n- [shared](shared/CLAUDE.md)",
		"shared/CLAUDE.md": "# shared\n",
		"projects/old/CLAUDE.md": "# old\n",
	});
	const brain = join(dir, "brain");
	await json([
		"brain",
		"clone",
		"main",
		"--remote",
		remote,
		"--path",
		brain,
		"--sections",
		"shared",
	]);
	await json(["brain", "update", "main", "--default-for", "code"]);

	const first = await json<Step[]>([
		"project",
		"init",
		"app",
		"--root",
		"code/app",
		"--name",
		"App",
	]);
	expect(statuses(first)).toEqual({
		"git repo": "done",
		project: "done",
		brain: "done",
		"sparse set": "done",
		"brain section": "done",
		"brain index": "done",
		"brain commit": "done",
		"brain push": "done",
	});
	const root = join(dir, "code/app");
	expect(existsSync(join(root, ".git"))).toBe(true);
	expect(await json<Project>(["project", "show", "app"])).toMatchObject({
		name: "App",
		root_dir: root,
		brain: "main",
		brain_dir: join(brain, "projects/app"),
	});
	for (const f of ["CLAUDE.md", "reference/CLAUDE.md", "working/CLAUDE.md"]) {
		expect(existsSync(join(brain, "projects/app", f))).toBe(true);
	}
	expect(readFileSync(join(brain, "CLAUDE.md"), "utf8")).toBe(
		"# brain\n- [shared](shared/CLAUDE.md)\n- [app](projects/app/CLAUDE.md)\n",
	);
	expect(git(brain, "sparse-checkout", "list").split("\n").sort()).toEqual([
		"",
		"projects/app",
		"shared",
	]);
	const log = () => git(dir, "--git-dir", remote, "log", "--format=%s", "main");
	expect(log()).toBe("brain: add project app\nseed\n");
	expect(
		git(brain, "show", "--name-only", "--format=", "HEAD").split("\n").sort(),
	).toEqual([
		"",
		"CLAUDE.md",
		"projects/app/CLAUDE.md",
		"projects/app/reference/CLAUDE.md",
		"projects/app/working/CLAUDE.md",
	]);

	const again = await run(["project", "init", "app", "--root", "code/app"]);
	expect(again.code).toBe(0);
	expect(again.stdout).toBe(
		[
			"git repo: already done",
			"project: already done",
			"brain: already done (main)",
			"sparse set: already done",
			"brain section: already done (projects/app)",
			"brain index: already done",
			"brain commit: already done",
			"brain push: already done",
			"",
		].join("\n"),
	);
	expect(log()).toBe("brain: add project app\nseed\n");
});

test("init never overwrites existing section files and moves a changed root", async () => {
	const { dir, json, git } = setup();
	const brain = join(dir, "brain");
	git(dir, "init", brain);
	write(join(brain, "projects/gs/CLAUDE.md"), "mine\n");
	await json(["brain", "add", "main", "--path", brain]);
	await json(["project", "add", "gs", "--root", "old"]);

	const steps = await json<Step[]>([
		"project",
		"init",
		"gs",
		"--root",
		"new",
		"--brain",
		"main",
	]);
	expect(statuses(steps)).toMatchObject({
		project: "done",
		"sparse set": "already done",
		"brain section": "done",
		"brain push": "skipped",
	});
	expect(readFileSync(join(brain, "projects/gs/CLAUDE.md"), "utf8")).toBe(
		"mine\n",
	);
	expect(readFileSync(join(brain, "CLAUDE.md"), "utf8")).toBe(
		"- [gs](projects/gs/CLAUDE.md)\n",
	);
	expect((await json<Project>(["project", "show", "gs"])).root_dir).toBe(
		join(dir, "new"),
	);
	// The user's own pre-existing file is never committed by init.
	expect(git(brain, "status", "--porcelain")).toBe(
		"?? projects/gs/CLAUDE.md\n",
	);
});

test("init never commits the user's unrelated edits", async () => {
	const { dir, env, run, json, git } = setup();
	const remote = bareRemote(dir, env, { "CLAUDE.md": "# brain\n" });
	const brain = join(dir, "brain");
	await json(["brain", "clone", "main", "--remote", remote, "--path", brain]);
	await json(["project", "init", "app", "--root", "app", "--brain", "main"]);
	const head = git(brain, "rev-parse", "HEAD");

	write(
		join(brain, "CLAUDE.md"),
		"# brain, edited\n- [app](projects/app/CLAUDE.md)\n",
	);
	write(join(brain, "projects/app/reference/CLAUDE.md"), "my notes\n");
	const again = await json<Step[]>(["project", "init", "app", "--root", "app"]);
	expect(new Set(again.map((s) => s.status))).toEqual(
		new Set(["already done"]),
	);
	expect(git(brain, "rev-parse", "HEAD")).toBe(head);
	expect(git(brain, "status", "--porcelain")).toBe(
		" M CLAUDE.md\n M projects/app/reference/CLAUDE.md\n",
	);

	const other = await run([
		"project",
		"init",
		"b",
		"--root",
		"b",
		"--brain",
		"main",
	]);
	expect(other.code).toBe(2);
	expect(other.stderr).toMatch(/CLAUDE\.md has uncommitted changes/);
	expect(existsSync(join(brain, "projects/b"))).toBe(false);
	expect(git(brain, "rev-parse", "HEAD")).toBe(head);
});

test("--github runs gh once with the repo name; no brain is a skipped step", async () => {
	const t = e2e();
	const bin = join(t.dir, "bin");
	const ghLog = join(t.dir, "gh.log");
	write(
		join(bin, "gh"),
		`#!/bin/sh\necho "$PWD $*" >> "${ghLog}"\ngit remote add origin https://example.invalid/gh1.git\n`,
	);
	chmodSync(join(bin, "gh"), 0o755);
	const { dir, run } = setup({ PATH: `${bin}:${process.env.PATH}` });
	// A dir named like a flag must reach gh as the repo name.
	const root = join(dir, "-gh1");

	const first = await run([
		"project",
		"init",
		"gh1",
		"--root",
		root,
		"--github",
	]);
	expect(first.code).toBe(0);
	expect(first.stdout).toBe(
		[
			"git repo: done",
			"github repo: done",
			"project: done",
			"brain: skipped (no brain for this root; pass --brain)",
			"",
		].join("\n"),
	);
	expect(readFileSync(ghLog, "utf8")).toBe(
		`${root} repo create --private --source ${root} -- -gh1\n`,
	);

	const again = await run([
		"project",
		"init",
		"gh1",
		"--root",
		root,
		"--github",
	]);
	expect(again.stdout).toMatch(/^github repo: already done$/m);
	expect(readFileSync(ghLog, "utf8").split("\n")).toHaveLength(2);
});

test("a failed brain push is reported after the local steps and exits 1", async () => {
	const { dir, env, run, json, git } = setup();
	const remote = bareRemote(dir, env, { "CLAUDE.md": "# brain\n" });
	const brain = join(dir, "brain");
	await json(["brain", "clone", "main", "--remote", remote, "--path", brain]);
	git(brain, "remote", "set-url", "--push", "origin", join(dir, "gone.git"));

	const res = await run([
		"project",
		"init",
		"p",
		"--root",
		"p",
		"--brain",
		"main",
	]);
	expect(res.code).toBe(1);
	expect(res.stdout).toMatch(/^brain commit: done$/m);
	expect(res.stdout).toMatch(
		/^brain push: failed \(retry with `uruk brain sync main`\)$/m,
	);
	expect(res.stderr).toMatch(/^error: git push failed: /);
	expect(`${res.stdout}${res.stderr}`.split("git push failed")).toHaveLength(2);
});
