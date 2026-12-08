import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@uruk/contract";
import { expect, test } from "vitest";
import { gitEnv, gitIn, write } from "./git-fixture.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

interface Item {
	key: string;
	brain?: string;
	action: string;
	project: string;
	note?: string;
}

/** Every file under `dir` (including `.git`) with a hash of its bytes. */
function snapshot(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (rel: string) => {
		for (const name of readdirSync(join(dir, rel))) {
			const r = join(rel, name);
			if (statSync(join(dir, r)).isDirectory()) walk(r);
			else
				out[r] = createHash("sha1")
					.update(readFileSync(join(dir, r)))
					.digest("hex");
		}
	};
	walk("");
	return out;
}

function setup() {
	const t = e2e();
	const env = gitEnv(t.dir);
	const git = gitIn(env);
	const repo = (path: string, commits: Record<string, string>[]) => {
		mkdirSync(path, { recursive: true });
		git(path, "init");
		commits.forEach((files, n) => {
			for (const [rel, text] of Object.entries(files))
				write(join(path, rel), text);
			git(path, "add", ".");
			git(path, "commit", "-m", `commit ${n}`);
		});
		return path;
	};
	const urHome = join(t.dir, "ur");
	const src = (key: string) => join(urHome, "projects", key, "brain");
	repo(src("gs"), [
		{ "CLAUDE.md": "# gs brain\n" },
		{ "reference/a.md": "# A\n" },
	]);
	repo(src("hy"), [{ "notes.md": "# hy\n" }]);
	write(join(src("hy"), "notes.md"), "# hy\nuncommitted\n");
	write(join(src("plain"), "x.md"), "not git\n");
	mkdirSync(src("empty"), { recursive: true });
	git(src("empty"), "init");
	mkdirSync(join(urHome, "projects", "nobrain"));

	const main = repo(join(t.dir, "main"), [{ "CLAUDE.md": "# main\n" }]);
	const ydn = repo(join(t.dir, "ydn"), [{ "CLAUDE.md": "# ydn" }]);
	const run = (args: string[]) => t.run(args, { env });
	const json = async <T>(args: string[]): Promise<T> => {
		const res = await run(["--output", "json", ...args]);
		expect(res.stderr, `uruk ${args.join(" ")}`).toBe("");
		expect(res.code).toBe(0);
		return (JSON.parse(res.stdout) as { data: T }).data;
	};
	const importUr = (...extra: string[]) =>
		json<{ dry_run: boolean; items: Item[] }>([
			"brain",
			"import-ur",
			"--ur-home",
			urHome,
			...extra,
		]);
	const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
	return { t, git, urHome, src, main, ydn, run, json, importUr, head };
}

const brief = (items: Item[]) =>
	items.map(({ key, brain, action, project }) => ({
		key,
		brain,
		action,
		project,
	}));

test("dry-run plans, the run imports with history, a re-run skips", async () => {
	const s = setup();
	await s.json(["brain", "add", "main", "--path", s.main]);
	await s.json(["brain", "add", "ydn", "--path", s.ydn]);
	await s.json(["project", "add", "hy"]);
	await s.json(["project", "add", "gs"]);
	await s.json(["project", "update", "gs", "--brain", "main"]);
	const sources = ["gs", "hy", "plain", "empty"].map((k) => s.src(k));
	const before = sources.map(snapshot);
	const heads = [s.head(s.main), s.head(s.ydn)];

	const plan = await s.importUr("--dry-run");
	expect(plan.dry_run).toBe(true);
	expect(brief(plan.items)).toEqual([
		{ key: "empty", brain: undefined, action: "skipped", project: "none" },
		{ key: "gs", brain: "ydn", action: "import", project: "unchanged" },
		{ key: "hy", brain: "main", action: "import", project: "set" },
		{ key: "plain", brain: undefined, action: "skipped", project: "none" },
	]);
	expect(plan.items[2]?.note).toMatch(/uncommitted/);
	expect([s.head(s.main), s.head(s.ydn)]).toEqual(heads);
	expect((await s.json<Project>(["project", "show", "hy"])).brain).toBeNull();

	const done = await s.importUr();
	expect(done.items.map((i) => i.action)).toEqual([
		"skipped",
		"imported",
		"imported",
		"skipped",
	]);
	// The source's commits are the import merge's second parent.
	expect(s.git(s.ydn, "rev-parse", "HEAD^2")).toBe(
		s.git(s.src("gs"), "rev-parse", "HEAD"),
	);
	const log = s.git(s.ydn, "log", "--format=%s", "HEAD^2");
	expect(log).toBe("commit 1\ncommit 0\n");
	expect(s.git(s.ydn, "log", "-1", "--format=%s")).toBe(
		"brain: import gs from ur\n",
	);
	expect(s.git(s.ydn, "status", "--porcelain")).toBe("");
	expect(readFileSync(join(s.ydn, "projects/gs/CLAUDE.md"), "utf8")).toBe(
		"# gs brain\n",
	);
	expect(readFileSync(join(s.ydn, "CLAUDE.md"), "utf8")).toBe(
		"# ydn\n- [gs](projects/gs/CLAUDE.md)\n",
	);
	expect(readFileSync(join(s.main, "projects/hy/notes.md"), "utf8")).toBe(
		"# hy\n",
	);
	expect((await s.json<Project>(["project", "show", "hy"])).brain).toBe("main");
	expect((await s.json<Project>(["project", "show", "gs"])).brain).toBe("main");
	expect(sources.map(snapshot)).toEqual(before);

	const afterHeads = [s.head(s.main), s.head(s.ydn)];
	const again = await s.importUr();
	expect(brief(again.items).map((i) => [i.key, i.action, i.project])).toEqual([
		["empty", "skipped", "none"],
		["gs", "already imported", "unchanged"],
		["hy", "already imported", "unchanged"],
		["plain", "skipped", "none"],
	]);
	expect([s.head(s.main), s.head(s.ydn)]).toEqual(afterHeads);
});

test("--map overrides the target; text output names each placement", async () => {
	const s = setup();
	await s.json(["brain", "add", "main", "--path", s.main]);
	const res = await s.run([
		"brain",
		"import-ur",
		"--ur-home",
		s.urHome,
		"--map",
		"gs=main",
	]);
	expect(res.stderr).toBe("");
	expect(res.code).toBe(0);
	expect(res.stdout).toContain("gs: ");
	expect(res.stdout).toContain(" -> main:projects/gs: imported");
	expect(s.git(s.main, "ls-files")).toContain("projects/gs/reference/a.md");
	expect(s.git(s.ydn, "ls-files")).toBe("CLAUDE.md\n");

	const bad = await s.run(["brain", "import-ur", "--map", "gs"]);
	expect(bad.code).toBe(2);
});

test("missing target brains and a dirty target fail before any change", async () => {
	const s = setup();
	await s.json(["brain", "add", "main", "--path", s.main]);
	const heads = s.head(s.main);
	const missing = await s.run(["brain", "import-ur", "--ur-home", s.urHome]);
	expect(missing.code).toBe(2);
	expect(missing.stderr).toMatch(/not registered: ydn/);
	expect(s.head(s.main)).toBe(heads);

	await s.json(["brain", "add", "ydn", "--path", s.ydn]);
	write(join(s.main, "scratch.md"), "wip\n");
	const dirty = await s.run(["brain", "import-ur", "--ur-home", s.urHome]);
	expect(dirty.code).toBe(2);
	expect(dirty.stderr).toMatch(/brain main .* uncommitted changes/);
	expect(s.head(s.main)).toBe(heads);
	expect(s.git(s.ydn, "ls-files")).toBe("CLAUDE.md\n");
});
