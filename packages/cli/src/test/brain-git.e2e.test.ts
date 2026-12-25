import { existsSync, readFileSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Brain, BrainHit } from "@uruk/contract";
import { expect, test } from "vitest";
import { bareRemote, gitE2e, write } from "./git-fixture.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

const SEED = {
	"CLAUDE.md": "# brain\n",
	"shared/a.md": "# A\nshared note\n",
	"projects/gs/x.md": "# X\ngs note\n",
	"projects/gs/ref/r.md": "# R\nref note\n",
	"projects/hy/y.md": "# Y\nhy note\n",
};

function setup() {
	const g = gitE2e(e2e());
	return { ...g, remote: bareRemote(g.dir, g.env, SEED) };
}

const sectionsOf = (data: { sections: string[] | null }) =>
	data.sections === null ? null : [...data.sections].sort();

test("clone with sections, then add and remove sections", async () => {
	const { dir, remote, run, json } = setup();
	const a = join(dir, "a");
	const brain = await json<Brain>([
		"brain",
		"clone",
		"a",
		"--remote",
		remote,
		"--path",
		"a",
		"--sections",
		"shared,projects/gs",
	]);
	expect(brain).toMatchObject({ name: "a", path: a, remote });
	expect(existsSync(join(a, "CLAUDE.md"))).toBe(true);
	expect(existsSync(join(a, "shared/a.md"))).toBe(true);
	expect(existsSync(join(a, "projects/gs/x.md"))).toBe(true);
	expect(existsSync(join(a, "projects/hy"))).toBe(false);
	expect(sectionsOf(await json(["brain", "sections", "a"]))).toEqual([
		"projects/gs",
		"shared",
	]);

	await json(["brain", "sections", "a", "add", "projects/hy"]);
	expect(existsSync(join(a, "projects/hy/y.md"))).toBe(true);
	const removed = await run(["brain", "sections", "a", "remove", "shared"]);
	expect(removed.code).toBe(0);
	expect(removed.stdout.split("\n").sort()).toEqual([
		"",
		"projects/gs",
		"projects/hy",
	]);
	expect(existsSync(join(a, "shared"))).toBe(false);

	const notIn = await run(["brain", "sections", "a", "remove", "nope"]);
	expect(notIn.code).toBe(2);
	// Paths that are not directories at HEAD are refused and change nothing.
	for (const [act, section] of [
		["remove", "projects/gs/nope"],
		["add", "projects/zzz"],
		["add", "projects/gs/x.md"],
	]) {
		const res = await run([
			"brain",
			"sections",
			"a",
			act as string,
			section as string,
		]);
		expect(res.code, `${act} ${section}`).toBe(2);
		expect(res.stderr).toMatch(/is not a directory in a/);
	}
	expect(sectionsOf(await json(["brain", "sections", "a"]))).toEqual([
		"projects/gs",
		"projects/hy",
	]);
	expect((await run(["brain", "sections", "a", "drop", "x"])).code).toBe(2);
	expect((await run(["brain", "sections", "a", "add"])).code).toBe(2);
});

test("full clone: sections is all; remove starts cone mode without it", async () => {
	const { dir, remote, run, json } = setup();
	const b = join(dir, "b");
	await json(["brain", "clone", "b", "--remote", remote, "--path", b]);
	expect(existsSync(join(b, "projects/hy/y.md"))).toBe(true);
	expect((await run(["brain", "sections", "b"])).stdout).toBe("all\n");

	const add = await run(["brain", "sections", "b", "add", "shared"]);
	expect(add.code).toBe(2);
	expect(add.stderr).toMatch(/already has every section/);

	const data = await json<{ sections: string[] }>([
		"brain",
		"sections",
		"b",
		"remove",
		"projects/hy",
	]);
	expect(sectionsOf(data)).toEqual(["projects/gs", "shared"]);
	expect(existsSync(join(b, "projects/hy"))).toBe(false);
	expect(existsSync(join(b, "projects/gs/x.md"))).toBe(true);

	// projects/gs has its own file and ref is its only subdirectory: cone mode
	// cannot drop ref and keep x.md, so it refuses instead of narrowing.
	const only = await run([
		"brain",
		"sections",
		"b",
		"remove",
		"projects/gs/ref",
	]);
	expect(only.code).toBe(2);
	expect(only.stderr).toMatch(
		/only subdirectory of projects\/gs.*remove projects\/gs instead/,
	);
	expect(existsSync(join(b, "projects/gs/x.md"))).toBe(true);
	expect(existsSync(join(b, "projects/gs/ref/r.md"))).toBe(true);
});

test("clone refuses a non-empty path, a taken name, and surfaces git errors", async () => {
	const { dir, remote, run, json } = setup();
	write(join(dir, "full/file"), "x");
	const full = await run([
		"brain",
		"clone",
		"c",
		"--remote",
		remote,
		"--path",
		"full",
	]);
	expect(full.code).toBe(2);
	expect(full.stderr).toMatch(/exists and is not empty/);

	await json(["brain", "add", "taken", "--path", "/elsewhere"]);
	const taken = await run([
		"brain",
		"clone",
		"taken",
		"--remote",
		remote,
		"--path",
		"t",
	]);
	expect(taken.code).toBe(2);
	expect(existsSync(join(dir, "t"))).toBe(false);

	const badName = await run([
		"brain",
		"clone",
		"Bad_Name",
		"--remote",
		remote,
		"--path",
		"bn",
	]);
	expect(badName.code).toBe(2);
	expect(badName.stderr).toMatch(/brain name must be lowercase/);
	expect(existsSync(join(dir, "bn"))).toBe(false);

	// Registration fails after the clone (path owned by another brain): the clone is removed.
	await json(["brain", "add", "owner", "--path", "owned"]);
	const owned = await run([
		"brain",
		"clone",
		"new",
		"--remote",
		remote,
		"--path",
		"owned",
	]);
	expect(owned.code).toBe(1);
	expect(owned.stderr).toMatch(
		/^error\[conflict\]: path .*owned already belongs to brain owner/,
	);
	expect(existsSync(join(dir, "owned"))).toBe(false);

	const bad = await run([
		"brain",
		"clone",
		"bad",
		"--remote",
		join(dir, "missing.git"),
		"--path",
		"bad",
	]);
	expect(bad.code).toBe(1);
	expect(bad.stderr).toMatch(/^error: git clone failed: .+/);
	expect((await json<Brain[]>(["brain", "list"])).map((b) => b.name)).toEqual([
		"owner",
		"taken",
	]);
});

test("two clones sync each other's changes and reindex; no-remote brains are skipped", async () => {
	const { dir, remote, run, json, git } = setup();
	const one = join(dir, "one");
	const two = join(dir, "two");
	await json(["brain", "clone", "one", "--remote", remote, "--path", one]);
	await json(["brain", "clone", "two", "--remote", remote, "--path", two]);
	const local = join(dir, "local");
	git(dir, "init", local);
	await json(["brain", "add", "local", "--path", local]);

	write(join(one, "shared/new.md"), "# New\nplatypus\n");
	git(one, "add", ".");
	git(one, "commit", "-m", "new");
	expect((await run(["brain", "sync", "one"])).stdout).toBe("one: synced\n");

	expect(await json(["brain", "sync", "--all"])).toEqual([
		{ brain: "local", status: "skipped", note: "no git remote" },
		{ brain: "one", status: "synced" },
		{ brain: "two", status: "synced" },
	]);
	expect(readFileSync(join(two, "shared/new.md"), "utf8")).toMatch(/platypus/);
	const hits = await json<BrainHit[]>([
		"brain",
		"search",
		"platypus",
		"--brain",
		"two",
	]);
	expect(hits.map((h) => h.rel_path)).toEqual(["shared/new.md"]);

	expect((await run(["brain", "sync"])).code).toBe(2);
	expect((await run(["brain", "sync", "one", "--all"])).code).toBe(2);
});

test("a sync conflict stops with exit 1, lists the files and leaves the rebase", async () => {
	const { dir, remote, run, json, git } = setup();
	const one = join(dir, "one");
	const two = join(dir, "two");
	await json(["brain", "clone", "one", "--remote", remote, "--path", one]);
	await json(["brain", "clone", "two", "--remote", remote, "--path", two]);
	for (const [clone, text] of [
		[one, "from one\n"],
		[two, "from two\n"],
	] as const) {
		write(join(clone, "shared/a.md"), text);
		git(clone, "commit", "-am", "edit");
	}
	expect((await run(["brain", "sync", "one"])).code).toBe(0);

	const res = await run(["brain", "sync", "two"]);
	expect(res.code).toBe(1);
	expect(res.stderr).toMatch(/rebase conflict in .*two/);
	expect(res.stderr).toMatch(/^ {2}shared\/a\.md$/m);
	expect(existsSync(join(two, ".git/rebase-merge"))).toBe(true);
	expect(git(dir, "--git-dir", remote, "log", "--format=%s", "main")).toBe(
		"edit\nseed\n",
	);
});

test("sync commits every change first, and refuses in the middle of a rebase", async () => {
	const { dir, remote, run, json, git } = setup();
	const one = join(dir, "one");
	await json(["brain", "clone", "one", "--remote", remote, "--path", one]);
	write(join(one, "shared/a b.md"), "# New\n");
	write(join(one, "projects/gs/x.md"), "# X\nchanged\n");
	git(one, "rm", "-q", "projects/hy/y.md");
	expect((await run(["brain", "sync", "one"])).stdout).toBe("one: synced\n");
	expect(git(one, "status", "--porcelain")).toBe("");
	expect(
		git(dir, "--git-dir", remote, "log", "-1", "--format=%B", "main"),
	).toBe(
		"brain: sync 3 files\n\nprojects/gs/x.md\nprojects/hy/y.md\nshared/a b.md\n\n",
	);
	// Nothing changed: no empty commit.
	await json(["brain", "sync", "one"]);
	expect(git(one, "rev-list", "--count", "HEAD")).toBe("2\n");

	write(join(one, ".git/rebase-merge/x"), "");
	write(join(one, "shared/late.md"), "late\n");
	const res = await run(["brain", "sync", "one"]);
	expect(res.code).toBe(1);
	expect(res.stderr).toMatch(/middle of a rebase or merge/);
	expect(git(one, "rev-list", "--count", "HEAD")).toBe("2\n");
});

test("sync --auto waits for quiet notes and open dream runs, and undoes a conflict", async () => {
	const { dir, remote, run, json, git } = setup();
	const one = join(dir, "one");
	const two = join(dir, "two");
	await json(["brain", "clone", "one", "--remote", remote, "--path", one]);
	await json(["brain", "clone", "two", "--remote", remote, "--path", two]);
	const auto = (name: string) => run(["brain", "sync", name, "--auto"]);
	const old = new Date(Date.now() - 10 * 60_000);
	const writeOld = (path: string, text: string) => {
		write(path, text);
		utimesSync(path, old, old);
	};

	write(join(one, "shared/a.md"), "from one\n");
	expect((await auto("one")).stdout).toMatch(
		/^\S+Z one: skipped \(notes were just edited\)\n$/,
	);
	utimesSync(join(one, "shared/a.md"), old, old);
	writeOld(join(one, ".dream/state.json"), "{}\n");
	expect((await auto("one")).stdout).toMatch(/a dream run is not committed/);
	expect(git(one, "rev-list", "--count", "HEAD")).toBe("1\n");
	git(one, "clean", "-fdq", ".dream");
	expect((await auto("one")).stdout).toMatch(/one: synced/);

	writeOld(join(two, "shared/a.md"), "from two\n");
	const res = await auto("two");
	expect(res.code).toBe(1);
	expect(res.stderr).toMatch(/conflicts with its remote/);
	expect(res.stderr).toMatch(/^ {2}shared\/a\.md$/m);
	expect(existsSync(join(two, ".git/rebase-merge"))).toBe(false);
	expect(git(two, "status", "--porcelain")).toBe("");
	expect(readFileSync(join(two, "shared/a.md"), "utf8")).toBe("from two\n");
});

test("clone without --path clones into $URUK_HOME/brain", async () => {
	const { dir, remote, json } = setup();
	const path = join(dirname(dir), "home", "brain");
	const brain = await json<Brain>([
		"brain",
		"clone",
		"main",
		"--remote",
		remote,
	]);
	expect(brain).toMatchObject({ name: "main", path, remote });
	expect(readFileSync(join(path, "CLAUDE.md"), "utf8")).toBe("# brain\n");
});
