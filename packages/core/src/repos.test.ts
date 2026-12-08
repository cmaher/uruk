import { describe, expect, test } from "vitest";
import { UrukError } from "./errors.js";
import { ProjectManager } from "./projects.js";
import { RepoManager } from "./repos.js";
import { testDb } from "./testing.js";

function setup() {
	const db = testDb();
	const projects = new ProjectManager(db);
	projects.add({ key: "gs", root_dir: "/w/gs" });
	return { db, projects, repos: new RepoManager(db, projects) };
}

function code(fn: () => unknown): string | undefined {
	try {
		fn();
	} catch (err) {
		if (err instanceof UrukError) return err.code;
		throw err;
	}
	return undefined;
}

describe("RepoManager", () => {
	test("add defaults path to name, normalises, and lists by name", () => {
		const { repos } = setup();
		repos.add("gs", { name: "web" });
		repos.add("gs", { name: "api", path: "./svc/api/" });
		expect(repos.list("gs")).toEqual([
			{ project: "gs", name: "api", path: "svc/api" },
			{ project: "gs", name: "web", path: "web" },
		]);
	});

	test("rejects duplicates, escaping paths and unknown projects", () => {
		const { repos } = setup();
		repos.add("gs", { name: "web" });
		expect(code(() => repos.add("gs", { name: "web" }))).toBe("conflict");
		expect(code(() => repos.add("gs", { name: "x", path: "../x" }))).toBe(
			"invalid_argument",
		);
		expect(code(() => repos.add("gs", { name: "x", path: "/abs" }))).toBe(
			"invalid_argument",
		);
		expect(code(() => repos.add("gs", { name: "" }))).toBe("invalid_argument");
		expect(code(() => repos.add("nope", { name: "x" }))).toBe("not_found");
		expect(code(() => repos.remove("gs", "nope"))).toBe("not_found");
	});

	test("remove clears the repo from tickets that named it", () => {
		const { db, repos } = setup();
		repos.add("gs", { name: "web" });
		db.prepare(
			`INSERT INTO ticket (project_id, seq, repo_id, rank, title, created_at, updated_at)
			 VALUES (1, 1, (SELECT id FROM repo WHERE name = 'web'), 'a0', 't', 'x', 'x')`,
		).run();
		repos.remove("gs", "web");
		expect(repos.list("gs")).toEqual([]);
		expect(db.prepare("SELECT repo_id FROM ticket").get()).toEqual({
			repo_id: null,
		});
	});
});
