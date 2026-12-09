import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Db } from "./db.js";
import { errorCode, testManagers as setup } from "./testing.js";

function insertTicket(db: Db, projectKey: string, seq: number): void {
	db.prepare(
		`INSERT INTO ticket (project_id, seq, rank, title, created_at, updated_at)
		 SELECT id, ?, 'a0', 't', 'x', 'x' FROM project WHERE key = ?`,
	).run(seq, projectKey);
}

function aliases(db: Db): string[] {
	return (
		db.prepare("SELECT alias FROM ticket_alias ORDER BY alias").all() as {
			alias: string;
		}[]
	).map((row) => row.alias);
}

describe("ProjectManager", () => {
	test("add defaults name to key and normalises root_dir", () => {
		const { projects } = setup();
		const project = projects.add({ key: "gs", root_dir: "/a/b/../gs/" });
		expect(project).toMatchObject({ key: "gs", name: "gs", root_dir: "/a/gs" });
		expect(projects.list().map((p) => p.key)).toEqual(["gs"]);
	});

	test("validation and conflicts use UrukError codes", () => {
		const { projects } = setup();
		projects.add({ key: "gs", root_dir: "/a/gs" });
		expect(errorCode(() => projects.add({ key: "Gs" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => projects.add({ key: "1x" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => projects.add({ key: "x-" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => projects.add({ key: "x", root_dir: "rel" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => projects.add({ key: "gs" }))).toBe("conflict");
		expect(
			errorCode(() => projects.add({ key: "x", root_dir: "/a/gs/" })),
		).toBe("conflict");
		expect(errorCode(() => projects.get("nope"))).toBe("not_found");
		expect(errorCode(() => projects.update("gs", { name: "" }))).toBe(
			"invalid_argument",
		);
	});

	test("update changes name and root_dir, null clears root_dir", () => {
		const { projects } = setup();
		projects.add({ key: "gs", root_dir: "/a/gs" });
		expect(
			projects.update("gs", { name: "Game", root_dir: "/b/gs" }),
		).toMatchObject({ name: "Game", root_dir: "/b/gs" });
		expect(projects.update("gs", { root_dir: null }).root_dir).toBeNull();
		expect(projects.get("gs").name).toBe("Game");
	});

	test("archive sets archived_at once, keeps tickets, unarchive clears it", () => {
		const { db, projects } = setup();
		projects.add({ key: "gs" });
		insertTicket(db, "gs", 1);
		expect(projects.get("gs").archived_at).toBeNull();
		const archived = projects.update("gs", { archived: true });
		expect(archived.archived_at).toEqual(expect.any(String));
		expect(projects.update("gs", { archived: true }).archived_at).toBe(
			archived.archived_at,
		);
		expect(projects.update("gs", { name: "G" }).archived_at).toBe(
			archived.archived_at,
		);
		expect(projects.list().map((p) => [p.key, p.archived_at])).toEqual([
			["gs", archived.archived_at],
		]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM ticket").get()).toEqual({
			n: 1,
		});
		expect(projects.update("gs", { archived: false }).archived_at).toBeNull();
	});

	test("rename aliases every ticket and changes the key", () => {
		const { db, projects } = setup();
		projects.add({ key: "old" });
		insertTicket(db, "old", 1);
		insertTicket(db, "old", 2);
		expect(projects.rename("old", "new").key).toBe("new");
		expect(aliases(db)).toEqual(["old-1", "old-2"]);
		expect(errorCode(() => projects.get("old"))).toBe("not_found");
		expect(errorCode(() => projects.rename("new", "Bad"))).toBe(
			"invalid_argument",
		);
		projects.add({ key: "other" });
		expect(errorCode(() => projects.rename("new", "other"))).toBe("conflict");
	});

	test("rename back repoints existing aliases", () => {
		const { db, projects } = setup();
		projects.add({ key: "a" });
		insertTicket(db, "a", 1);
		projects.rename("a", "b");
		projects.rename("b", "a");
		expect(aliases(db)).toEqual(["a-1", "b-1"]);
	});

	test("a retired key cannot be reused while its aliases point elsewhere", () => {
		const { db, projects } = setup();
		projects.add({ key: "old" });
		insertTicket(db, "old", 1);
		projects.rename("old", "new");
		expect(errorCode(() => projects.add({ key: "old" }))).toBe("conflict");
		projects.add({ key: "other" });
		expect(errorCode(() => projects.rename("other", "old"))).toBe("conflict");
		// Non-numeric aliases (imported ur IDs) never collide with live IDs.
		db.prepare(
			"INSERT INTO ticket_alias (alias, ticket_id) VALUES ('fresh-abcde', 1)",
		).run();
		expect(projects.add({ key: "fresh" }).key).toBe("fresh");
		// Renaming back to the project's own former key is fine.
		expect(projects.rename("new", "old").key).toBe("old");
	});

	test("a zero-padded alias (an imported ur ID) does not retire its key", () => {
		const { db, projects } = setup();
		projects.add({ key: "a" });
		insertTicket(db, "a", 1);
		db.prepare(
			"INSERT INTO ticket_alias (alias, ticket_id) VALUES ('zz-01', 1)",
		).run();
		expect(projects.add({ key: "zz" }).key).toBe("zz");
	});

	test("a failure mid-rename leaves nothing changed", () => {
		const { db, projects } = setup();
		projects.add({ key: "old" });
		insertTicket(db, "old", 1);
		db.exec(
			`CREATE TRIGGER fail_rename BEFORE UPDATE OF key ON project
			 BEGIN SELECT RAISE(ABORT, 'boom'); END`,
		);
		expect(() => projects.rename("old", "new")).toThrow("boom");
		expect(aliases(db)).toEqual([]);
		expect(projects.get("old").key).toBe("old");
	});

	test("root_dir and cwd compare by real path through symlinks", () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "uruk-real-")));
		try {
			const real = join(base, "real");
			mkdirSync(join(real, "sub"), { recursive: true });
			const link = join(base, "link");
			symlinkSync(real, link);
			const { projects } = setup();
			expect(projects.add({ key: "gs", root_dir: link }).root_dir).toBe(real);
			expect(projects.resolveCwd(join(real, "sub"))?.project.key).toBe("gs");
			expect(projects.resolveCwd(join(link, "sub"))?.project.key).toBe("gs");
			expect(projects.update("gs", { root_dir: link }).root_dir).toBe(real);
			// A path that does not exist yet is stored normalised as given.
			expect(
				projects.add({ key: "ur", root_dir: `${base}/nope/../gone` }).root_dir,
			).toBe(join(base, "gone"));
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("resolveCwd picks the longest project and repo prefix", () => {
		const { projects, repos } = setup();
		projects.add({ key: "outer", root_dir: "/w" });
		projects.add({ key: "foo", root_dir: "/w/foo" });
		repos.add("foo", { name: "api", path: "services/api" });
		repos.add("foo", { name: "services", path: "services" });

		const deep = projects.resolveCwd("/w/foo/services/api/src");
		expect(deep?.project.key).toBe("foo");
		expect(deep?.repo).toEqual({
			project: "foo",
			name: "api",
			path: "services/api",
		});
		expect(projects.resolveCwd("/w/foo/services/apiary")?.repo?.name).toBe(
			"services",
		);
		expect(projects.resolveCwd("/w/foo")?.repo).toBeNull();
		expect(projects.resolveCwd("/w/foobar")?.project.key).toBe("outer");
		expect(projects.resolveCwd("/elsewhere")).toBeNull();
		expect(errorCode(() => projects.resolveCwd("rel"))).toBe(
			"invalid_argument",
		);
	});
});

describe("ProjectManager brain fields", () => {
	test("set a brain, default and custom section, clear", () => {
		const { brains, projects } = setup();
		brains.add({ name: "main", path: "/b/main" });
		expect(projects.add({ key: "gs" })).toMatchObject({
			brain: null,
			brain_section: null,
			brain_dir: null,
		});
		expect(projects.update("gs", { brain: "main" })).toMatchObject({
			brain: "main",
			brain_section: "projects/gs",
			brain_dir: "/b/main/projects/gs",
		});
		expect(
			projects.update("gs", { brain_section: "./work/gs/" }),
		).toMatchObject({ brain_section: "work/gs", brain_dir: "/b/main/work/gs" });
		expect(projects.list()[0]?.brain_dir).toBe("/b/main/work/gs");
		expect(projects.update("gs", { brain_section: null }).brain_section).toBe(
			"projects/gs",
		);
		expect(projects.update("gs", { brain: null })).toMatchObject({
			brain: null,
			brain_section: null,
			brain_dir: null,
		});
	});

	test("brain field errors", () => {
		const { brains, projects } = setup();
		brains.add({ name: "main", path: "/b/main" });
		projects.add({ key: "gs" });
		expect(errorCode(() => projects.update("gs", { brain: "nope" }))).toBe(
			"not_found",
		);
		expect(errorCode(() => projects.update("gs", { brain_section: "x" }))).toBe(
			"invalid_argument",
		);
		expect(
			errorCode(() =>
				projects.update("gs", { brain: "main", brain_section: "../x" }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				projects.update("gs", { brain: null, brain_section: "x" }),
			),
		).toBe("invalid_argument");
	});

	test("rename pins a default section to the old key", () => {
		const { brains, projects } = setup();
		brains.add({ name: "main", path: "/b/main" });
		projects.add({ key: "gs" });
		projects.update("gs", { brain: "main" });
		expect(projects.rename("gs", "gx")).toMatchObject({
			brain_section: "projects/gs",
			brain_dir: "/b/main/projects/gs",
		});
	});
});
