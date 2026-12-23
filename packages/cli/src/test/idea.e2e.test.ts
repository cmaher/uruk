import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Idea } from "@uruk/contract";
import { expect, test } from "vitest";
import { useE2e } from "./harness.js";

const e2e = useE2e();

test("ideas: add, list, edit, drop, restore and promote", async () => {
	const { json, run, dir } = e2e();
	const cwd = join(dir, "gs");
	mkdirSync(cwd);
	await json(["project", "add", "gs", "--root", cwd]);
	const text = async (args: string[], at = cwd) => {
		const res = await run(args, { cwd: at });
		expect(res.stderr, args.join(" ")).toBe("");
		return res.stdout.trimEnd();
	};
	const ids = async (args: string[] = [], at = cwd) =>
		(await json<Idea[]>(["idea", "list", ...args], { cwd: at })).map(
			(i) => i.id,
		);

	expect(await text(["idea", "add", "wind board", "--body", "fast"])).toBe(
		"Created gs-I1",
	);
	expect(await text(["idea", "add", "misc", "--general"])).toBe("Created I-1");
	expect(await text(["idea", "add", "outside"], dir)).toBe("Created I-2");
	expect(await text(["idea", "add", "far", "-p", "gs"], dir)).toBe(
		"Created gs-I2",
	);
	expect(await ids()).toEqual(["gs-I2", "gs-I1"]);
	expect(await ids(["--general"])).toEqual(["I-2", "I-1"]);
	expect(await ids(["--all"])).toEqual(["gs-I2", "I-2", "I-1", "gs-I1"]);
	expect(await ids([], dir)).toHaveLength(4);

	expect(await text(["idea", "drop", "gs-i2"])).toBe("Dropped gs-I2");
	expect(await ids()).toEqual(["gs-I1"]);
	expect(await ids(["--dropped"])).toEqual(["gs-I2"]);
	expect(await text(["idea", "restore", "gs-I2"])).toBe("Restored gs-I2");
	expect(await text(["idea", "update", "I-1", "-p", "gs"])).toBe(
		"Updated gs-I3",
	);

	await json(["roadmap", "create", "Q1", "-p", "gs"]);
	expect(
		await text([
			"idea",
			"promote",
			"gs-I1",
			"--to",
			"feature",
			"--roadmap",
			"gs-R1",
		]),
	).toBe("Promoted gs-I1 -> gs-F1");
	expect(await text(["idea", "promote", "I-1", "--to", "roadmap"])).toBe(
		"Promoted gs-I3 -> gs-R2",
	);
	await text(["feature", "update", "gs-F1", "--general"]);
	const shown = await text(["idea", "show", "gs-I1"]);
	expect(shown).toMatch(/^Status: +promoted\nPromoted to: +F-1$/m);
	expect(shown).toMatch(/\n\nfast$/);
	expect(await text(["feature", "show", "F-1"])).toMatch(/^Idea: +gs-I1$/m);
	expect(await text(["roadmap", "show", "gs-R2"])).toMatch(/^Idea: +gs-I3$/m);
	expect(await ids(["--promoted"])).toEqual(["gs-I3", "gs-I1"]);
	await text(["idea", "drop", "gs-I2"]);
	expect(await ids(["--promoted", "--dropped"])).toHaveLength(3);
	expect(await ids(["--every-status", "--all"])).toHaveLength(4);
	expect(await text(["idea", "list", "--promoted"])).toMatch(
		/^gs-I1 +promoted -> F-1 +\d{4}-\d\d-\d\d +wind board$/m,
	);

	expect((await run(["idea", "drop", "gs-I1"])).code).toBe(1);
	for (const args of [
		["idea", "promote", "I-2"],
		["idea", "promote", "I-2", "--to", "ticket"],
		["idea", "promote", "I-2", "--to", "roadmap", "--roadmap", "gs-R1"],
		["idea", "update", "I-2"],
		["idea", "add", "x", "-p", "gs", "--general"],
		["idea", "list", "--general", "--all"],
	]) {
		expect((await run(args)).code, args.join(" ")).toBe(2);
	}
});
