import { homedir } from "node:os";
import { join } from "node:path";
import type { Brain, Project } from "@uruk/contract";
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
	expect((await run(["brain", "add", "x"])).code).toBe(2);
	expect((await run(["brain", "update", "x"])).code).toBe(2);
	expect(
		(await run(["brain", "update", "x", "--remote", "u", "--no-remote"])).code,
	).toBe(2);
	expect(
		(await run(["project", "update", "gs", "--brain", "m", "--no-brain"])).code,
	).toBe(2);
});
