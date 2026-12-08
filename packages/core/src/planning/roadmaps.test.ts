import { describe, expect, test } from "vitest";
import { UrukError } from "../errors.js";
import { ProjectManager } from "../projects.js";
import { RepoManager } from "../repos.js";
import { testDb } from "../testing.js";
import { TicketManager } from "../tickets/manager.js";
import { FeatureManager } from "./features.js";
import { RoadmapManager } from "./roadmaps.js";

function setup() {
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	const roadmaps = new RoadmapManager(db);
	const features = new FeatureManager(db, roadmaps);
	projects.add({ key: "gs" });
	projects.add({ key: "ur" });
	return { tickets, roadmaps, features };
}

function code(fn: () => unknown): string {
	try {
		fn();
	} catch (err) {
		if (err instanceof UrukError) return err.code;
		throw err;
	}
	throw new Error("expected an UrukError");
}

describe("RoadmapManager", () => {
	test("create nests roadmaps under R-<n> parents", () => {
		const { roadmaps } = setup();
		roadmaps.create({ title: "top" });
		const child = roadmaps.create({ title: "child", parent: "r-1" });
		expect(child).toMatchObject({
			id: "R-2",
			parent: "R-1",
			status: "backlog",
		});
		expect(code(() => roadmaps.create({ title: "x", parent: "R-9" }))).toBe(
			"invalid_parent",
		);
		expect(code(() => roadmaps.get("R-9"))).toBe("not_found");
	});

	test("rejects parent cycles", () => {
		const { roadmaps } = setup();
		roadmaps.create({ title: "a" });
		roadmaps.create({ title: "b", parent: "R-1" });
		roadmaps.create({ title: "c", parent: "R-2" });
		expect(code(() => roadmaps.update("R-1", { parent: "R-1" }))).toBe("cycle");
		expect(code(() => roadmaps.update("R-1", { parent: "R-3" }))).toBe("cycle");
		expect(roadmaps.update("R-3", { parent: "R-1" }).parent).toBe("R-1");
		expect(roadmaps.update("R-3", { parent: null }).parent).toBeNull();
	});

	test("rollup includes child roadmaps' features and their tickets", () => {
		const { roadmaps, features, tickets } = setup();
		roadmaps.create({ title: "top" });
		roadmaps.create({ title: "child", parent: "R-1" });
		roadmaps.create({ title: "grandchild", parent: "R-2" });
		roadmaps.create({ title: "unrelated" });
		features.create({ title: "f1", roadmap: "R-1" });
		features.create({ title: "f2", roadmap: "R-3", status: "completed" });
		features.create({ title: "f3", roadmap: "R-4" });
		tickets.create({ project: "gs", title: "t1", feature: "F-1" });
		tickets.create({ project: "ur", title: "t2", feature: "F-2" });
		tickets.create({ project: "ur", title: "t3", feature: "F-3" });
		tickets.update("ur-1", { status: "closed" });
		const top = roadmaps.get("R-1");
		expect(top.feature_counts).toEqual({
			backlog: 1,
			planned: 0,
			in_progress: 0,
			completed: 1,
			canceled: 0,
		});
		expect(top.ticket_counts).toEqual({ open: 1, in_progress: 0, closed: 1 });
		expect(roadmaps.get("R-2").ticket_counts).toEqual({
			open: 0,
			in_progress: 0,
			closed: 1,
		});
	});

	test("list filters by parent and status; rank orders siblings", () => {
		const { roadmaps } = setup();
		roadmaps.create({ title: "top" });
		roadmaps.create({ title: "a", parent: "R-1" });
		roadmaps.create({ title: "b", parent: "R-1", status: "planned" });
		roadmaps.rank("R-3", { before: "R-2" });
		expect(roadmaps.list({ parent: "R-1" }).map((r) => r.title)).toEqual([
			"b",
			"a",
		]);
		expect(roadmaps.list({ statuses: ["planned"] }).map((r) => r.id)).toEqual([
			"R-3",
		]);
		expect(
			roadmaps
				.list({ statuses: ["planned", "backlog"] })
				.map((r) => r.id)
				.sort(),
		).toEqual(["R-1", "R-2", "R-3"]);
		expect(roadmaps.list()).toHaveLength(3);
		expect(code(() => roadmaps.rank("R-2", { after: "R-1" }))).toBe(
			"invalid_argument",
		);
	});

	test("update changes fields and re-appends rank under a new parent", () => {
		const { roadmaps } = setup();
		roadmaps.create({ title: "p" });
		roadmaps.create({ title: "kid", parent: "R-1" });
		roadmaps.create({ title: "x" });
		const moved = roadmaps.update("R-3", {
			title: "y",
			body: "b",
			status: "canceled",
			parent: "R-1",
		});
		expect(moved).toMatchObject({ title: "y", body: "b", status: "canceled" });
		expect(moved.rank > roadmaps.get("R-2").rank).toBe(true);
	});

	test("reparenting appends after the new parent's existing children", () => {
		const { roadmaps } = setup();
		roadmaps.create({ title: "old" });
		roadmaps.create({ title: "new" });
		roadmaps.create({ title: "moving", parent: "R-1" });
		for (const title of ["k1", "k2", "k3"]) {
			roadmaps.create({ title, parent: "R-2" });
		}
		roadmaps.update("R-3", { parent: "R-2" });
		const kids = roadmaps.list({ parent: "R-2" });
		expect(kids.map((r) => r.title)).toEqual(["k1", "k2", "k3", "moving"]);
		expect(new Set(kids.map((r) => r.rank)).size).toBe(4);
	});

	test("an empty parent ref is rejected on create, as on update", () => {
		const { roadmaps } = setup();
		roadmaps.create({ title: "a" });
		expect(code(() => roadmaps.create({ title: "b", parent: "" }))).toBe(
			"invalid_parent",
		);
		expect(code(() => roadmaps.update("R-1", { parent: "" }))).toBe(
			"invalid_parent",
		);
	});
});
