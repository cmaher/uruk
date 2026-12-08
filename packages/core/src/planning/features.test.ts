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

describe("FeatureManager", () => {
	test("create assigns global F-<n> ids and defaults", () => {
		const { features, roadmaps } = setup();
		roadmaps.create({ title: "r" });
		const a = features.create({ title: "a" });
		const b = features.create({
			title: "b",
			roadmap: "r-1",
			status: "planned",
		});
		expect(a).toMatchObject({
			id: "F-1",
			roadmap: null,
			status: "backlog",
			body: "",
			ticket_counts: { open: 0, in_progress: 0, closed: 0 },
		});
		expect(b).toMatchObject({ id: "F-2", roadmap: "R-1", status: "planned" });
		expect(features.get("f-2").title).toBe("b");
	});

	test("rejects bad input", () => {
		const { features } = setup();
		expect(code(() => features.create({ title: " " }))).toBe(
			"invalid_argument",
		);
		expect(code(() => features.create({ title: "a", roadmap: "R-9" }))).toBe(
			"invalid_argument",
		);
		expect(code(() => features.create({ title: "a", roadmap: "" }))).toBe(
			"invalid_argument",
		);
		expect(code(() => features.get("F-9"))).toBe("not_found");
		expect(code(() => features.get("gs-1"))).toBe("not_found");
	});

	test("rollup counts tickets by status across projects", () => {
		const { features, tickets } = setup();
		features.create({ title: "a" });
		tickets.create({ project: "gs", title: "1", feature: "F-1" });
		tickets.create({ project: "ur", title: "2", feature: "F-1" });
		tickets.create({ project: "ur", title: "3", feature: "F-1" });
		tickets.create({ project: "gs", title: "other" });
		tickets.update("ur-2", { status: "closed" });
		expect(features.get("F-1").ticket_counts).toEqual({
			open: 2,
			in_progress: 0,
			closed: 1,
		});
	});

	test("update changes fields and re-appends rank when the roadmap changes", () => {
		const { features, roadmaps } = setup();
		roadmaps.create({ title: "r" });
		features.create({ title: "x", roadmap: "R-1" });
		features.create({ title: "a" });
		const updated = features.update("F-2", {
			title: "b",
			body: "body",
			status: "in_progress",
			roadmap: "R-1",
		});
		expect(updated).toMatchObject({
			title: "b",
			body: "body",
			status: "in_progress",
			roadmap: "R-1",
		});
		expect(updated.rank > features.get("F-1").rank).toBe(true);
		expect(features.update("F-2", { roadmap: null }).roadmap).toBeNull();
	});

	test("list filters by roadmap and status, ordered by rank", () => {
		const { features, roadmaps } = setup();
		roadmaps.create({ title: "r" });
		features.create({ title: "a", roadmap: "R-1" });
		features.create({ title: "b", roadmap: "R-1", status: "planned" });
		features.create({ title: "c" });
		expect(
			features
				.list()
				.map((f) => f.id)
				.sort(),
		).toEqual(["F-1", "F-2", "F-3"]);
		expect(features.list({ roadmap: "R-1" }).map((f) => f.id)).toEqual([
			"F-1",
			"F-2",
		]);
		expect(features.list({ statuses: ["planned"] }).map((f) => f.id)).toEqual([
			"F-2",
		]);
		expect(
			features
				.list({ statuses: ["planned", "backlog"] })
				.map((f) => f.id)
				.sort(),
		).toEqual(["F-1", "F-2", "F-3"]);
		expect(code(() => features.list({ roadmap: "R-5" }))).toBe("not_found");
	});

	test("ranking works within a roadmap", () => {
		const { features, roadmaps } = setup();
		roadmaps.create({ title: "r" });
		for (const title of ["a", "b", "c"]) {
			features.create({ title, roadmap: "R-1" });
		}
		features.create({ title: "elsewhere" });
		features.rank("F-3", { before: "F-1" });
		expect(features.list({ roadmap: "R-1" }).map((f) => f.title)).toEqual([
			"c",
			"a",
			"b",
		]);
		features.rank("F-3", { after: "F-2" });
		expect(features.list({ roadmap: "R-1" }).map((f) => f.title)).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(code(() => features.rank("F-1", { before: "F-4" }))).toBe(
			"invalid_argument",
		);
	});
});
