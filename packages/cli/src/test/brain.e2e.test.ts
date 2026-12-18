import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Brain, BrainHit, Project, ReindexResult } from "@uruk/contract";
import { expect, test } from "vitest";
import { useE2e } from "./harness.js";

const e2e = useE2e();

test("brain add/list/show/update/remove with json and text output", async () => {
	const { dir, json, run } = e2e();
	const added = await json<Brain>([
		"brain",
		"add",
		"ydn",
		"--path",
		"brains/ydn",
		"--default-for",
		"~/ydn",
		"--remote",
		"git@x:ydn.git",
	]);
	expect(added).toMatchObject({
		name: "ydn",
		path: join(dir, "brains/ydn"),
		remote: "git@x:ydn.git",
		default_for: join(homedir(), "ydn"),
	});

	const list = await run(["brain", "list"]);
	expect(list.stdout).toMatch(/^NAME +PATH +DEFAULT FOR$/m);
	expect(list.stdout).toMatch(/^ydn +\S+brains\/ydn +\S+\/ydn$/m);
	const shown = await run(["brain", "show", "ydn"]);
	expect(shown.stdout).toMatch(/^Remote: +git@x:ydn\.git$/m);

	const updated = await json<Brain>([
		"brain",
		"update",
		"ydn",
		"--no-remote",
		"--no-default-for",
		"--path",
		"/abs/ydn",
	]);
	expect(updated).toMatchObject({
		path: "/abs/ydn",
		remote: null,
		default_for: null,
	});
	expect((await run(["brain", "remove", "ydn"])).stdout).toBe(
		"Removed brain ydn\n",
	);
	expect(await json<Brain[]>(["brain", "list"])).toEqual([]);
});

test("project update sets and clears the brain; show prints it", async () => {
	const { json, run } = e2e();
	await json(["brain", "add", "main", "--path", "/b/main"]);
	await json(["project", "add", "gs"]);
	const set = await json<Project>([
		"project",
		"update",
		"gs",
		"--brain",
		"main",
		"--section",
		"work/gs",
	]);
	expect(set).toMatchObject({
		brain: "main",
		brain_section: "work/gs",
		brain_dir: "/b/main/work/gs",
	});
	const text = await run(["project", "show", "gs"]);
	expect(text.stdout).toMatch(/^Brain dir: +\/b\/main\/work\/gs$/m);

	const removed = await run(["brain", "remove", "main"]);
	expect(removed.code).toBe(1);
	expect(removed.stderr).toMatch(/^error\[conflict\]: /);

	const cleared = await json<Project>([
		"project",
		"update",
		"gs",
		"--no-brain",
	]);
	expect(cleared).toMatchObject({ brain: null, brain_dir: null });
});

test("brain usage errors exit 2", async () => {
	const { run } = e2e();
	expect((await run(["brain", "update", "x"])).code).toBe(2);
	expect(
		(await run(["brain", "update", "x", "--remote", "u", "--no-remote"])).code,
	).toBe(2);
	expect(
		(await run(["project", "update", "gs", "--brain", "m", "--no-brain"])).code,
	).toBe(2);
});

test("brain reindex and search with json and text output", async () => {
	const { dir, json, run } = e2e();
	const root = join(dir, "brain");
	mkdirSync(join(root, "projects/gs"), { recursive: true });
	mkdirSync(join(root, "shared"));
	writeFileSync(join(root, "projects/gs/arch.md"), "# Arch\nthe walrus plan");
	writeFileSync(join(root, "shared/style.md"), "# Style\nwalrus style");
	await json(["brain", "add", "main", "--path", root]);
	await json(["project", "add", "gs"]);
	await json(["project", "update", "gs", "--brain", "main"]);

	expect(await json<ReindexResult[]>(["brain", "reindex"])).toEqual([
		{ brain: "main", indexed: 2, removed: 0, skipped: 0, missing: false },
	]);
	expect((await run(["brain", "reindex", "main"])).stdout).toMatch(
		/^main +0 +0 +0$/m,
	);

	const all = await json<BrainHit[]>(["brain", "search", "walrus"]);
	expect(all.map((h) => h.rel_path).sort()).toEqual([
		"projects/gs/arch.md",
		"shared/style.md",
	]);
	const project = await json<BrainHit[]>([
		"brain",
		"search",
		"walrus",
		"--project",
		"gs",
	]);
	expect(project.map((h) => h.title)).toEqual(["Arch"]);
	const text = await run(["brain", "search", "walrus", "--shared"]);
	expect(text.stdout).toBe(
		`${join(root, "shared/style.md")}  Style\n    # Style «walrus» style\n`,
	);
	expect((await run(["brain", "search", "zzz"])).stdout).toBe("No matches.\n");
	expect(
		(await run(["brain", "search", "x", "--project", "gs", "--shared"])).code,
	).toBe(2);
	expect((await run(["brain", "search", "x", "--limit", "z"])).code).toBe(2);

	await json(["brain", "add", "gone", "--path", join(dir, "gone")]);
	const all2 = await run(["brain", "reindex"]);
	expect(all2.code).toBe(0);
	expect(all2.stdout).toMatch(/^main +0 +0 +0$/m);
	expect(all2.stdout).not.toMatch(/gone/);
	expect(all2.stderr).toBe(
		"warning: brain gone: directory is missing; skipped\n",
	);
});

test("brain add defaults --path to $URUK_HOME/brain and refuses a second brain there", async () => {
	const { json, run, dir } = e2e();
	const home = join(dirname(dir), "home");
	const main = await json<Brain>(["brain", "add", "main"]);
	expect(main.path).toBe(join(home, "brain"));
	const again = await run(["brain", "add", "other"]);
	expect(again.code).toBe(2);
	expect(again.stderr).toContain(
		`brain main already uses ${join(home, "brain")}`,
	);
	expect(again.stderr).toContain("--path");
	expect(
		(await json<Brain>(["brain", "add", "other", "--path", "elsewhere"])).path,
	).toBe(join(dir, "elsewhere"));
});
