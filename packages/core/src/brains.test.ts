import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { brainSection } from "./brains.js";
import { openDatabase } from "./db.js";
import { createManagers } from "./managers.js";
import { MIGRATIONS_DIR, migrate } from "./migrate.js";
import { errorCode, testManagers as setup } from "./testing.js";

describe("BrainManager", () => {
	test("add, get, list, update and remove", () => {
		const { brains } = setup();
		const main = brains.add({ name: "main", path: "/b/main/" });
		expect(main).toMatchObject({
			name: "main",
			path: "/b/main",
			remote: null,
			default_for: null,
		});
		brains.add({
			name: "ydn",
			path: "/b/ydn",
			remote: "git@x:ydn.git",
			default_for: "/home/ydn",
		});
		expect(brains.list().map((b) => b.name)).toEqual(["main", "ydn"]);
		expect(
			brains.update("ydn", { remote: null, default_for: "/h/ydn" }),
		).toMatchObject({ path: "/b/ydn", remote: null, default_for: "/h/ydn" });
		expect(brains.update("ydn", { default_for: null }).default_for).toBeNull();
		expect(brains.remove("ydn").name).toBe("ydn");
		expect(errorCode(() => brains.get("ydn"))).toBe("not_found");
	});

	test("validation and uniqueness errors", () => {
		const { brains } = setup();
		brains.add({ name: "main", path: "/b/main", default_for: "/home" });
		expect(errorCode(() => brains.add({ name: "Main", path: "/x" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => brains.add({ name: "two", path: "rel" }))).toBe(
			"invalid_argument",
		);
		expect(
			errorCode(() =>
				brains.add({ name: "two", path: "/x", default_for: "rel" }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() => brains.add({ name: "two", path: "/x", remote: "" })),
		).toBe("invalid_argument");
		expect(errorCode(() => brains.add({ name: "main", path: "/x" }))).toBe(
			"conflict",
		);
		expect(errorCode(() => brains.add({ name: "two", path: "/b/main" }))).toBe(
			"conflict",
		);
		expect(
			errorCode(() =>
				brains.add({ name: "two", path: "/x", default_for: "/home" }),
			),
		).toBe("conflict");
		brains.add({ name: "two", path: "/x" });
		expect(errorCode(() => brains.update("two", { path: "/b/main" }))).toBe(
			"conflict",
		);
		expect(brains.update("main", { path: "/b/main" }).path).toBe("/b/main");
	});

	test("resolveForRoot: longest whole-segment prefix, else the single fallback", () => {
		const { brains } = setup();
		expect(brains.resolveForRoot("/a/x")).toBeNull();
		brains.add({ name: "main", path: "/b/main" });
		brains.add({ name: "ydn", path: "/b/ydn", default_for: "/a/ydn" });
		brains.add({ name: "deep", path: "/b/deep", default_for: "/a/ydn/deep" });
		brains.add({ name: "yd", path: "/b/yd", default_for: "/a/yd" });
		expect(brains.resolveForRoot("/a/ydn/gs")?.name).toBe("ydn");
		expect(brains.resolveForRoot("/a/ydn")?.name).toBe("ydn");
		expect(brains.resolveForRoot("/a/ydn/deep/x")?.name).toBe("deep");
		expect(brains.resolveForRoot("/a/ydnx")?.name).toBe("main");
		expect(brains.resolveForRoot("/a/yd/q")?.name).toBe("yd");
		brains.add({ name: "other", path: "/b/other" });
		expect(brains.resolveForRoot("/elsewhere")).toBeNull();
		expect(errorCode(() => brains.resolveForRoot("rel"))).toBe(
			"invalid_argument",
		);
	});

	test("remove refuses while projects reference the brain", () => {
		const { brains, projects } = setup();
		brains.add({ name: "main", path: "/b/main" });
		projects.add({ key: "gs" });
		projects.update("gs", { brain: "main" });
		expect(errorCode(() => brains.remove("main"))).toBe("conflict");
		projects.update("gs", { brain: null });
		expect(brains.remove("main").name).toBe("main");
	});

	test("brainSection rejects escapes and normalises", () => {
		expect(brainSection("./projects/gs/")).toBe("projects/gs");
		expect(brainSection("shared")).toBe("shared");
		for (const bad of ["/abs", "..", "a/../b", "a/..", "", ".", "a\\..\\b"]) {
			expect(
				errorCode(() => brainSection(bad)),
				bad,
			).toBe("invalid_argument");
		}
	});
});

describe("resolveForRoot with symlinks", () => {
	test("matches a default_for stored before its dir existed under a symlinked parent", () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "uruk-core-")));
		try {
			mkdirSync(join(base, "real"));
			symlinkSync(join(base, "real"), join(base, "link"));
			const { brains } = setup();
			brains.add({ name: "main", path: "/b/main" });
			brains.add({
				name: "ydn",
				path: "/b/ydn",
				default_for: join(base, "link", "ydn"),
			});
			mkdirSync(join(base, "real", "ydn", "gs"), { recursive: true });
			expect(brains.resolveForRoot(join(base, "link", "ydn", "gs"))?.name).toBe(
				"ydn",
			);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});

describe("002_brain migration", () => {
	test("applies to an existing 001 database, keeping its projects", () => {
		const dir = mkdtempSync(join(tmpdir(), "uruk-core-"));
		try {
			copyFileSync(
				join(MIGRATIONS_DIR, "001_initial.sql"),
				join(dir, "001_initial.sql"),
			);
			const db = openDatabase(":memory:");
			migrate(db, dir);
			db.prepare("INSERT INTO project (key, name) VALUES ('gs', 'gs')").run();
			expect(migrate(db)).toBeGreaterThan(0);
			expect(createManagers(db).projects.get("gs")).toMatchObject({
				key: "gs",
				brain: null,
				brain_section: null,
				brain_dir: null,
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("project.brain_id is a foreign key to brain", () => {
		const { db } = setup();
		expect(() =>
			db
				.prepare(
					"INSERT INTO project (key, name, brain_id) VALUES ('gs', 'gs', 99)",
				)
				.run(),
		).toThrow(/FOREIGN KEY/);
	});
});
