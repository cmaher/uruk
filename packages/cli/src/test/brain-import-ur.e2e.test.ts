import { createHash } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	utimesSync,
} from "node:fs";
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
	notes: string[];
}
interface Result {
	dry_run: boolean;
	items: Item[];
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

/** Moves a file's mtime so git's index entry for it goes stale (a plain `git status` would rewrite the index). */
const staleStat = (path: string) => utimesSync(path, 1_000_000, 1_000_000);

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
	repo(join(urHome, "projects", "nested"), [{ "brain/x.md": "# x\n" }]);
	mkdirSync(src("empty"), { recursive: true });
	git(src("empty"), "init");
	mkdirSync(join(urHome, "projects", "nobrain"));

	const main = join(t.dir, "main");
	const other = join(t.dir, "other");
	const run = (args: string[]) => t.run(args, { env });
	const json = async <T>(args: string[]): Promise<T> => {
		const res = await run(["--output", "json", ...args]);
		expect(res.stderr, `uruk ${args.join(" ")}`).toBe("");
		expect(res.code).toBe(0);
		return (JSON.parse(res.stdout) as { data: T }).data;
	};
	const args = (extra: string[]) => [
		"brain",
		"import-ur",
		"--ur-home",
		urHome,
		...extra,
	];
	const importUr = (...extra: string[]) => json<Result>(args(extra));
	/** Runs import-ur expecting `code`; returns stderr and the parsed result (if any). */
	const importRaw = async (code: number, ...extra: string[]) => {
		const res = await run(["--output", "json", ...args(extra)]);
		expect(res.code, res.stderr).toBe(code);
		const data =
			res.stdout === ""
				? undefined
				: (JSON.parse(res.stdout) as { data: Result }).data;
		return { stderr: res.stderr, data };
	};
	const register = async () => {
		await json(["brain", "add", "main", "--path", main]);
		await json(["brain", "add", "other", "--path", other]);
	};
	const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
	const sources = ["gs", "hy", "plain", "empty"].map(src);
	sources.push(join(urHome, "projects", "nested"));
	return {
		t,
		env,
		git,
		repo,
		urHome,
		src,
		sources,
		main,
		other,
		run,
		json,
		importUr,
		importRaw,
		register,
		head,
	};
}

const brief = (items: Item[]) =>
	items.map(({ key, brain, action, project }) => ({
		key,
		brain,
		action,
		project,
	}));

const notes = (r: Result, key: string) =>
	r.items.find((i) => i.key === key)?.notes.join("; ") ?? "";

test("dry-run plans, the run imports every key into main with history, a re-run skips", async () => {
	const s = setup();
	s.repo(s.main, [{ "CLAUDE.md": "# main\n" }]);
	s.repo(s.other, [{ "CLAUDE.md": "# other\n" }]);
	await s.register();
	await s.json(["project", "add", "hy"]);
	await s.json(["project", "add", "gs"]);
	await s.json(["project", "update", "gs", "--brain", "other"]);
	staleStat(join(s.main, "CLAUDE.md"));
	staleStat(join(s.src("gs"), "CLAUDE.md"));
	const targets = [snapshot(s.main), snapshot(s.other)];
	const sourcesStale = s.sources.map(snapshot);

	const plan = await s.importUr("--dry-run");
	expect(plan.dry_run).toBe(true);
	expect(brief(plan.items)).toEqual([
		{ key: "empty", brain: undefined, action: "skipped", project: "none" },
		{ key: "gs", brain: "main", action: "import", project: "unchanged" },
		{ key: "hy", brain: "main", action: "import", project: "set" },
		{ key: "nested", brain: undefined, action: "skipped", project: "none" },
		{ key: "plain", brain: undefined, action: "skipped", project: "none" },
	]);
	expect(notes(plan, "hy")).toMatch(/uncommitted/);
	expect(notes(plan, "gs")).toMatch(/project gs keeps brain other, not main/);
	expect(notes(plan, "nested")).toMatch(/inside another repository/);
	expect(notes(plan, "plain")).toBe("not a git repo");
	// Dry-run wrote nothing, not even an index refresh.
	expect([snapshot(s.main), snapshot(s.other)]).toEqual(targets);
	expect(s.sources.map(snapshot)).toEqual(sourcesStale);
	expect((await s.json<Project>(["project", "show", "hy"])).brain).toBeNull();

	const done = await s.importUr();
	expect(done.items.map((i) => i.action)).toEqual([
		"skipped",
		"imported",
		"imported",
		"skipped",
		"skipped",
	]);
	// Per key: a merge (second parent = source HEAD), then the pointer as its own commit.
	expect(s.git(s.main, "log", "--first-parent", "--format=%s")).toBe(
		"brain: index hy\nbrain: import hy from ur\nbrain: index gs\nbrain: import gs from ur\ncommit 0\n",
	);
	expect(s.git(s.main, "rev-parse", "HEAD~3^2")).toBe(
		s.git(s.src("gs"), "rev-parse", "HEAD"),
	);
	expect(s.git(s.main, "log", "--format=%s", "HEAD~3^2")).toBe(
		"commit 1\ncommit 0\n",
	);
	expect(notes(done, "gs")).toMatch(/history: source HEAD \w+/);
	expect(s.git(s.main, "status", "--porcelain")).toBe("");
	expect(readFileSync(join(s.main, "projects/gs/CLAUDE.md"), "utf8")).toBe(
		"# gs brain\n",
	);
	// hy had no CLAUDE.md, so its pointer names the directory.
	expect(readFileSync(join(s.main, "CLAUDE.md"), "utf8")).toBe(
		"# main\n- [gs](projects/gs/CLAUDE.md)\n- [hy](projects/hy/)\n",
	);
	expect(readFileSync(join(s.main, "projects/hy/notes.md"), "utf8")).toBe(
		"# hy\n",
	);
	expect(snapshot(s.other)).toEqual(targets[1]);
	expect((await s.json<Project>(["project", "show", "hy"])).brain).toBe("main");
	expect((await s.json<Project>(["project", "show", "gs"])).brain).toBe(
		"other",
	);
	expect(s.sources.map(snapshot)).toEqual(sourcesStale);

	const afterHead = s.head(s.main);
	const again = await s.importUr();
	expect(brief(again.items).map((i) => [i.key, i.action, i.project])).toEqual([
		["empty", "skipped", "none"],
		["gs", "already imported", "unchanged"],
		["hy", "already imported", "unchanged"],
		["nested", "skipped", "none"],
		["plain", "skipped", "none"],
	]);
	expect(s.head(s.main)).toBe(afterHead);
});

test("a missing pointer on an imported section is repaired on re-run", async () => {
	const s = setup();
	s.repo(s.main, [{ "CLAUDE.md": "# main\n" }]);
	s.repo(s.other, [{ "CLAUDE.md": "# other\n" }]);
	await s.register();
	await s.importUr();
	write(join(s.main, "CLAUDE.md"), "# main\n- [hy](projects/hy/)\n");
	s.git(s.main, "commit", "-am", "drop pointer");

	const plan = await s.importUr("--dry-run");
	expect(notes(plan, "gs")).toMatch(/index pointer missing/);
	const again = await s.importUr();
	expect(again.items.find((i) => i.key === "gs")?.action).toBe(
		"already imported",
	);
	expect(readFileSync(join(s.main, "CLAUDE.md"), "utf8")).toBe(
		"# main\n- [hy](projects/hy/)\n- [gs](projects/gs/CLAUDE.md)\n",
	);
	expect(s.git(s.main, "log", "-1", "--format=%s")).toBe("brain: index gs\n");
	expect(s.git(s.main, "status", "--porcelain")).toBe("");
});

test("targets without commits are seeded first (fresh init and empty clone)", async () => {
	const s = setup();
	mkdirSync(s.main);
	s.git(s.main, "init");
	const bare = join(s.t.dir, "empty.git");
	s.git(s.t.dir, "init", "--bare", bare);
	s.git(s.t.dir, "clone", bare, s.other);
	await s.register();

	const plan = await s.importUr("--dry-run", "--map", "gs=other");
	expect(notes(plan, "gs")).toMatch(/seed: other has no commits/);
	expect(notes(plan, "hy")).toMatch(/seed: main has no commits/);
	expect(readdirSync(s.main)).toEqual([".git"]);

	const done = await s.importUr("--map", "gs=other");
	expect(done.items.filter((i) => i.action === "imported").length).toBe(2);
	expect(s.git(s.main, "log", "--format=%s", "--first-parent")).toBe(
		"brain: index hy\nbrain: import hy from ur\nbrain: seed main\n",
	);
	expect(readFileSync(join(s.main, "CLAUDE.md"), "utf8")).toBe(
		"# main\n- [hy](projects/hy/)\n",
	);
	expect(readFileSync(join(s.other, "CLAUDE.md"), "utf8")).toBe(
		"# other\n- [gs](projects/gs/CLAUDE.md)\n",
	);
	expect(s.git(s.other, "ls-files")).toContain("projects/gs/reference/a.md");
});

test("a section of other origin is a conflict; other keys still import", async () => {
	const s = setup();
	s.repo(s.main, [
		{ "CLAUDE.md": "# main\n", "projects/hy/CLAUDE.md": "# scaffold\n" },
	]);
	s.repo(s.other, [{ "CLAUDE.md": "# other\n" }]);
	await s.register();
	const mainHead = s.head(s.main);

	const { stderr, data } = await s.importRaw(1, "--map", "gs=other");
	expect(stderr).toMatch(/main:projects\/hy/);
	const hy = data?.items.find((i) => i.key === "hy");
	expect(hy?.action).toBe("conflict");
	expect(hy?.notes.join()).toMatch(/move or remove it, or use --map/);
	expect(data?.items.find((i) => i.key === "gs")?.action).toBe("imported");
	expect(s.head(s.main)).toBe(mainHead);
});

test("--map overrides the target; unknown keys warn; text names each placement", async () => {
	const s = setup();
	s.repo(s.main, [{ "CLAUDE.md": "# main\n" }]);
	s.repo(s.other, [{ "CLAUDE.md": "# other\n" }]);
	await s.register();
	const res = await s.run([
		"brain",
		"import-ur",
		"--ur-home",
		s.urHome,
		"--map",
		"gs=other",
		"zz=main",
	]);
	expect(res.code).toBe(0);
	expect(res.stderr).toMatch(/warning: --map zz: no ur brain/);
	expect(res.stdout).toContain(" -> other:projects/gs: imported");
	expect(res.stdout).toContain(" -> main:projects/hy: imported");
	expect(s.git(s.other, "ls-files")).toContain("projects/gs/reference/a.md");
	expect(s.git(s.main, "ls-files")).not.toContain("projects/gs/");

	const bad = await s.run(["brain", "import-ur", "--map", "gs"]);
	expect(bad.code).toBe(2);
});

test("missing target brains and a dirty target fail before any change", async () => {
	const s = setup();
	s.repo(s.main, [{ "CLAUDE.md": "# main\n" }]);
	s.repo(s.other, [{ "CLAUDE.md": "# other\n" }]);
	await s.json(["brain", "add", "main", "--path", s.main]);
	const heads = s.head(s.main);
	const missing = await s.importRaw(2, "--map", "gs=other");
	expect(missing.stderr).toMatch(/not registered: other/);
	expect(s.head(s.main)).toBe(heads);

	await s.json(["brain", "add", "other", "--path", s.other]);
	write(join(s.main, "scratch.md"), "wip\n");
	const dirty = await s.importRaw(2, "--map", "gs=other");
	expect(dirty.stderr).toMatch(/brain main .* uncommitted changes/);
	expect(s.head(s.main)).toBe(heads);
	expect(s.git(s.other, "ls-files")).toBe("CLAUDE.md\n");
});
