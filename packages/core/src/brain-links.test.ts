import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { crossSectionLinks, normalizeTitle, sectionOf } from "./brain-links.js";
import { errorCode, testManagers } from "./testing.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function write(dir: string, rel: string, text: string) {
	const path = join(dir, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

/** A brain with sections shared, projects/aa and projects/bb, and projects aa, bb in it. */
function setup() {
	const m = testManagers();
	const path = realpathSync(mkdtempSync(join(tmpdir(), "uruk-links-")));
	dirs.push(path);
	const files: Record<string, string> = {
		"CLAUDE.md": "- [aa](projects/aa/CLAUDE.md)\n",
		"projects/aa/reference/auth.md":
			"# Auth flow\n[bb's tokens](../../bb/reference/tokens.md#top) " +
			"[local](other.md) [shared](../../../shared/reference/style.md) " +
			"[web](https://example.com/x.md) [out](../../../../x.md)\n" +
			"## Token Rotation!\n```\n# Not A Heading\n```\n",
		"projects/aa/reference/other.md": "# Other\n",
		"projects/aa/CLAUDE.md": "# Reference\n",
		"projects/bb/reference/tokens.md":
			"# Tokens\n## token rotation\n# Not A Heading\n[dir](../../aa/)\n",
		"projects/bb/CLAUDE.md": "# Reference\n",
		"shared/reference/style.md": "# Style\n",
	};
	for (const [rel, text] of Object.entries(files)) write(path, rel, text);
	m.brains.add({ name: "main", path });
	for (const key of ["aa", "bb", "cc"]) m.projects.add({ key });
	m.projects.update("aa", { brain: "main" });
	m.projects.update("bb", { brain: "main" });
	return { ...m, path };
}

describe("sections and links", () => {
	test("sectionOf", () => {
		expect(sectionOf("shared/a.md")).toBe("shared");
		expect(sectionOf("projects/aa/x/y.md")).toBe("projects/aa");
		expect(sectionOf("projects/README.md")).toBeNull();
		expect(sectionOf("projects/aa", true)).toBe("projects/aa");
		expect(sectionOf("CLAUDE.md")).toBeNull();
	});

	test("crossSectionLinks keeps relative links into other sections only", () => {
		expect(
			crossSectionLinks(
				"projects/aa/r/x.md",
				"[a](../../bb/y.md) [b](z.md) [c](../../../shared/s.md?x) [d](/abs.md) [e](#h)",
			).map((l) => l.to_path),
		).toEqual(["projects/bb/y.md", "shared/s.md"]);
		expect(crossSectionLinks("CLAUDE.md", "[a](projects/aa/x.md)")).toEqual([]);
	});

	test("link forms: titles, <dest>, escapes, parentheses, section roots; code and images skipped", () => {
		const body = [
			'[t](../../bb/a.md "Title") [u](<../../bb/b c.md>) [v](../../bb/c%20d.md)',
			"[w](../../bb/f(1).md) [root](../../bb) [shared](../../../shared)",
			"![img](../../bb/pic.md) `[code](../../bb/code.md)` [x](../../bb/x.md 'q')",
			"```",
			"[fenced](../../bb/fenced.md)",
			"```",
			"[bad](../../bb/100%.md)",
		].join("\n");
		expect(
			crossSectionLinks("projects/aa/r/x.md", body).map((l) => l.to_path),
		).toEqual([
			"projects/bb/a.md",
			"projects/bb/b c.md",
			"projects/bb/c d.md",
			"projects/bb/f(1).md",
			"projects/bb",
			"shared",
			"projects/bb/x.md",
			"projects/bb/100%.md",
		]);
	});

	test("normalizeTitle", () => {
		expect(normalizeTitle("  Token Rotation! ")).toBe("token rotation");
	});
});

describe("BrainLinkManager", () => {
	test("reindex fills brain_link; candidates cover markdown, tickets and duplicates", () => {
		const m = setup();
		m.brainIndex.reindex("main");
		const a = m.tickets.create({ project: "aa", title: "a" });
		const b = m.tickets.create({ project: "bb", title: "b" });
		const a2 = m.tickets.create({ project: "aa", title: "a2" });
		const c = m.tickets.create({ project: "cc", title: "c" });
		m.tickets.create({ project: "bb", title: "child", parent: a.id });
		m.graph.addBlock(b.id, a.id);
		m.graph.addLink(a.id, a2.id); // same project: not reported
		m.graph.addLink(a.id, c.id); // cc is not in this brain
		m.graph.addLink(b.id, a2.id); // across projects in this brain
		const got = m.brainLinks.candidates("main");
		expect(got.map((c) => [c.kind, c.sections, c.evidence])).toEqual([
			[
				"markdown",
				["projects/aa", "projects/bb"],
				[
					"projects/aa/reference/auth.md",
					"projects/bb/reference/tokens.md",
					"[bb's tokens](../../bb/reference/tokens.md#top)",
				],
			],
			[
				"markdown",
				["projects/aa", "shared"],
				[
					"projects/aa/reference/auth.md",
					"shared/reference/style.md",
					"[shared](../../../shared/reference/style.md)",
				],
			],
			[
				"markdown",
				["projects/aa", "projects/bb"],
				["projects/bb/reference/tokens.md", "projects/aa", "[dir](../../aa/)"],
			],
			["ticket", ["projects/aa", "projects/bb"], ["aa-1 blocks bb-1"]],
			["ticket", ["projects/aa", "projects/bb"], ["aa-1 parent of bb-2"]],
			["ticket", ["projects/aa", "projects/bb"], ["bb-1 relates to aa-2"]],
			[
				"duplicate",
				["projects/aa", "projects/bb"],
				[
					"token rotation",
					"projects/aa/reference/auth.md",
					"projects/bb/reference/tokens.md",
				],
			],
		]);
		expect(
			got.every((c) => (c.kind === "markdown") === (c.created_at !== null)),
		).toBe(true);
	});

	test("reindex replaces links per brain and keeps created_at of surviving ones", () => {
		const m = setup();
		m.brainIndex.reindex("main");
		m.db.prepare("UPDATE brain_link SET created_at = 'old'").run();
		write(m.path, "projects/bb/reference/tokens.md", "# Tokens\n");
		m.brainIndex.reindex("main");
		m.brainIndex.reindex("main");
		const rows = m.db
			.prepare("SELECT to_path, created_at FROM brain_link ORDER BY to_path")
			.all();
		expect(rows).toEqual([
			{ to_path: "projects/bb/reference/tokens.md", created_at: "old" },
			{ to_path: "shared/reference/style.md", created_at: "old" },
		]);
		expect(m.brainLinks.countSince("main", null)).toBe(2);
		expect(m.brainLinks.countSince("main", "old")).toBe(0);
	});

	test("unknown brain is not_found", () => {
		const m = setup();
		expect(errorCode(() => m.brainLinks.candidates("nope"))).toBe("not_found");
	});
});
