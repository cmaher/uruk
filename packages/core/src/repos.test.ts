import { describe, expect, test } from "vitest";
import { errorCode, testManagers } from "./testing.js";

function setup() {
	const m = testManagers();
	m.projects.add({ key: "gs", root_dir: "/w/gs" });
	return m;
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
		expect(errorCode(() => repos.add("gs", { name: "web" }))).toBe("conflict");
		expect(errorCode(() => repos.add("gs", { name: "x", path: "../x" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => repos.add("gs", { name: "x", path: "/abs" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => repos.add("gs", { name: "" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => repos.add("nope", { name: "x" }))).toBe("not_found");
		expect(errorCode(() => repos.remove("gs", "nope"))).toBe("not_found");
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
