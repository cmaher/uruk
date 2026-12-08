import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { ftsQuery } from "./brain-index.js";
import { docTitle, MAX_DOC_BYTES } from "./brain-index-scan.js";
import { errorCode, testManagers } from "./testing.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function brainDir(files: Record<string, string>): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "uruk-brain-")));
	dirs.push(dir);
	for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
	return dir;
}

function write(dir: string, rel: string, text: string, mtimeSec?: number) {
	const path = join(dir, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	if (mtimeSec !== undefined) utimesSync(path, mtimeSec, mtimeSec);
}

function setup(files: Record<string, string>) {
	const m = testManagers();
	const path = brainDir(files);
	m.brains.add({ name: "main", path });
	return { ...m, path };
}

const paths = (hits: { rel_path: string }[]) => hits.map((h) => h.rel_path);

describe("BrainIndexManager.reindex", () => {
	test("indexes markdown, skipping dot dirs, node_modules and non-markdown", () => {
		const { brainIndex } = setup({
			"README.md": "# Overview\nthe zebra lives here",
			"projects/gs/arch.md": "---\ntitle: Architecture\n---\n# Ignored\nzebra",
			"notes.txt": "zebra",
			".git/x.md": "zebra",
			".dream/y.md": "zebra",
			"node_modules/z.md": "zebra",
		});
		expect(brainIndex.reindex("main")).toEqual({
			brain: "main",
			indexed: 2,
			removed: 0,
			skipped: 0,
			missing: false,
		});
		const hits = brainIndex.search({ query: "zebra" });
		expect(paths(hits).sort()).toEqual(["README.md", "projects/gs/arch.md"]);
		expect(hits.find((h) => h.rel_path === "README.md")?.title).toBe(
			"Overview",
		);
	});

	test("rescans only changed files and drops vanished ones", () => {
		const { brainIndex, path } = setup({});
		write(path, "a.md", "apple", 1000);
		write(path, "b.md", "banana", 1000);
		brainIndex.reindex("main");
		expect(brainIndex.reindex("main")).toMatchObject({
			indexed: 0,
			removed: 0,
		});
		write(path, "a.md", "cherry", 2000);
		rmSync(join(path, "b.md"));
		expect(brainIndex.reindex("main")).toMatchObject({
			indexed: 1,
			removed: 1,
		});
		expect(paths(brainIndex.search({ query: "cherry" }))).toEqual(["a.md"]);
		expect(brainIndex.search({ query: "apple" })).toEqual([]);
		expect(brainIndex.search({ query: "banana" })).toEqual([]);
	});

	test("skips huge and unreadable files and does not follow symlinked dirs", () => {
		const outside = brainDir({ "loop.md": "kiwi" });
		const { brainIndex, path } = setup({
			"big.md": `kiwi ${"x".repeat(MAX_DOC_BYTES)}`,
			"locked.md": "kiwi",
			"ok.md": "kiwi",
		});
		chmodSync(join(path, "locked.md"), 0);
		symlinkSync(outside, join(path, "linked"));
		symlinkSync(path, join(path, "self"));
		const result = brainIndex.reindex("main");
		chmodSync(join(path, "locked.md"), 0o644);
		expect(result).toMatchObject({ indexed: 1, skipped: 2 });
		expect(paths(brainIndex.search({ query: "kiwi" }))).toEqual(["ok.md"]);
	});

	test("a missing directory is not_found when named, reported or skipped across all brains", () => {
		const { brains, brainIndex } = setup({ "a.md": "fig" });
		brains.add({ name: "gone", path: "/nonexistent/uruk-brain" });
		expect(errorCode(() => brainIndex.reindex("gone"))).toBe("not_found");
		expect(brainIndex.reindexAll()).toEqual([
			{ brain: "gone", indexed: 0, removed: 0, skipped: 0, missing: true },
			{ brain: "main", indexed: 1, removed: 0, skipped: 0, missing: false },
		]);
		expect(brains.get("main").indexed_at).not.toBeNull();
		expect(paths(brainIndex.search({ query: "fig" }))).toEqual(["a.md"]);
		expect(
			errorCode(() => brainIndex.search({ query: "fig", brain: "gone" })),
		).toBe("not_found");
	});

	test("a changed size is re-read even when the mtime is unchanged", () => {
		const { brainIndex, path } = setup({});
		write(path, "a.md", "plum", 1000);
		brainIndex.reindex("main");
		write(path, "a.md", "pear pear", 1000);
		expect(brainIndex.reindex("main")).toMatchObject({ indexed: 1 });
		expect(paths(brainIndex.search({ query: "pear" }))).toEqual(["a.md"]);
	});

	test("moving a brain drops its index so the next search rescans", () => {
		const { brains, brainIndex, db } = setup({ "old.md": "lime" });
		expect(paths(brainIndex.search({ query: "lime" }))).toEqual(["old.md"]);
		const moved = brainDir({ "new.md": "lime" });
		expect(brains.update("main", { path: moved }).indexed_at).toBeNull();
		expect(db.prepare("SELECT COUNT(*) AS n FROM brain_doc").get()).toEqual({
			n: 0,
		});
		expect(paths(brainIndex.search({ query: "lime" }))).toEqual(["new.md"]);
		brains.update("main", { remote: "git@x:y.git" });
		expect(brains.get("main").indexed_at).not.toBeNull();
	});

	test("removing a brain drops its documents", () => {
		const { brains, brainIndex, db } = setup({ "a.md": "x" });
		brainIndex.reindex("main");
		brains.remove("main");
		expect(db.prepare("SELECT COUNT(*) AS n FROM brain_doc").get()).toEqual({
			n: 0,
		});
	});
});

describe("BrainIndexManager.search", () => {
	test("ranks title matches first and returns paths and snippets", () => {
		const { brainIndex, path } = setup({
			"body.md": "# Misc\nsome text about penguins and more",
			"title.md": "# Penguins\nall about birds",
		});
		const hits = brainIndex.search({ query: "penguins" });
		expect(paths(hits)).toEqual(["title.md", "body.md"]);
		expect(hits[1]).toEqual({
			brain: "main",
			rel_path: "body.md",
			abs_path: join(path, "body.md"),
			title: "Misc",
			snippet: expect.stringContaining("«penguins»"),
		});
		expect(paths(brainIndex.search({ query: "pengu*" }))).toHaveLength(2);
		expect(brainIndex.search({ query: "penguins", limit: 1 })).toHaveLength(1);
	});

	test("lazily reindexes stale brains but not fresh ones", () => {
		const { brainIndex, db, path } = setup({ "a.md": "first" });
		expect(paths(brainIndex.search({ query: "first" }))).toEqual(["a.md"]);
		write(path, "b.md", "second");
		expect(brainIndex.search({ query: "second" })).toEqual([]);
		db.prepare("UPDATE brain SET indexed_at = ?").run(
			new Date(Date.now() - 61_000).toISOString(),
		);
		expect(paths(brainIndex.search({ query: "second" }))).toEqual(["b.md"]);
	});

	test("filters by brain, project section and shared", () => {
		const { brains, brainIndex, projects, path } = setup({
			"projects/gs/a.md": "mango",
			"projects/gsx/b.md": "mango",
			"shared/c.md": "mango",
		});
		const other = brainDir({ "shared/d.md": "mango" });
		brains.add({ name: "other", path: other });
		projects.add({ key: "gs" });
		projects.update("gs", { brain: "main" });
		projects.add({ key: "nb" });
		const all = (input: object) =>
			paths(brainIndex.search({ query: "mango", ...input })).sort();
		expect(all({})).toHaveLength(4);
		expect(all({ brain: "other" })).toEqual(["shared/d.md"]);
		expect(all({ project: "gs" })).toEqual(["projects/gs/a.md"]);
		expect(all({ shared: true })).toEqual(["shared/c.md", "shared/d.md"]);
		expect(all({ shared: true, brain: "main" })).toEqual(["shared/c.md"]);
		expect(
			errorCode(() => brainIndex.search({ query: "x", project: "nb" })),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				brainIndex.search({ query: "x", project: "gs", brain: "other" }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				brainIndex.search({ query: "x", project: "gs", shared: true }),
			),
		).toBe("invalid_argument");
		expect(path).toBeTruthy();
	});

	test("FTS syntax in the query is literal, never an error", () => {
		const { brainIndex } = setup({ "a.md": "plain words: NEAR and OR" });
		for (const query of [
			'"unbalanced',
			"a AND OR NOT",
			"NEAR(x y)",
			"col:words",
			"(paren",
			"^start - x*",
		]) {
			expect(() => brainIndex.search({ query })).not.toThrow();
		}
		expect(paths(brainIndex.search({ query: "OR near" }))).toEqual(["a.md"]);
		expect(errorCode(() => brainIndex.search({ query: " * - " }))).toBe(
			"invalid_argument",
		);
		expect(
			paths(brainIndex.search({ query: "plain\u0000words\u0007" })),
		).toEqual(["a.md"]);
		expect(errorCode(() => brainIndex.search({ query: "\u0000" }))).toBe(
			"invalid_argument",
		);
		expect(
			errorCode(() => brainIndex.search({ query: "a".repeat(1001) })),
		).toBe("invalid_argument");
	});
});

describe("helpers", () => {
	test("ftsQuery quotes terms and keeps a trailing prefix star", () => {
		expect(ftsQuery('a "b c* *')).toBe('"a" """b" "c"*');
	});

	test("docTitle: frontmatter, then heading, then file name", () => {
		expect(docTitle("x/a.md", "---\ntitle: 'Quoted'\n---\n# H")).toBe("Quoted");
		expect(
			docTitle("x/a.md", "---\ntags: [a]\n---\ntext\n## Sub\n# Head #"),
		).toBe("Head");
		expect(docTitle("x/a.md", "no heading")).toBe("a");
	});

	test("docTitle: BOM, fenced code, block and empty scalars, comments, escapes", () => {
		expect(docTitle("a.md", "\uFEFF---\ntitle: Bom\n---\n")).toBe("Bom");
		expect(docTitle("a.md", "\uFEFF# Bom head")).toBe("Bom head");
		expect(
			docTitle("a.md", "```sh\n# comment\n```\n~~~\n# also\n~~~\n# Real"),
		).toBe("Real");
		expect(docTitle("a.md", "---\ntitle: >\n  folded\n---\n# Head")).toBe(
			"Head",
		);
		expect(docTitle("a.md", "---\ntitle: |\n  lit\n---\n# Head")).toBe("Head");
		expect(docTitle("a.md", "---\ntitle:\n---\n# Head")).toBe("Head");
		expect(docTitle("a.md", "---\ntitle: Plain # note\n---\n")).toBe("Plain");
		expect(docTitle("a.md", "---\ntitle: 'It''s # here'\n---\n")).toBe(
			"It's # here",
		);
	});
});
