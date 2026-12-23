import { describe, expect, test } from "vitest";
import { errorCode, testManagers } from "../testing.js";

function setup() {
	const m = testManagers();
	for (const key of ["gs", "ur"]) m.projects.add({ key });
	return m;
}

describe("IdeaManager", () => {
	test("create, edit and defaults", () => {
		const { ideas } = setup();
		expect(ideas.create({ title: "a" })).toEqual({
			id: "I-1",
			title: "a",
			body: "",
			project: null,
			status: "open",
			promoted_to: null,
			created_at: expect.any(String),
			updated_at: expect.any(String),
		});
		expect(ideas.update("I-1", { body: "notes" })).toMatchObject({
			title: "a",
			body: "notes",
		});
		expect(errorCode(() => ideas.create({ title: " " }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => ideas.update("I-1", { title: "" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => ideas.get("F-1"))).toBe("not_found");
	});

	test("lists newest first, open unless asked otherwise", () => {
		const { ideas } = setup();
		for (const title of ["a", "b", "c", "d"]) ideas.create({ title });
		ideas.drop("I-2");
		ideas.promote("I-3", { to: "roadmap" });
		const titles = (query?: Parameters<typeof ideas.list>[0]) =>
			ideas.list(query).map((i) => i.title);
		expect(titles()).toEqual(["d", "a"]);
		expect(titles({ status: [] })).toEqual(["d", "a"]);
		expect(titles({ status: ["dropped"] })).toEqual(["b"]);
		expect(titles({ status: ["open", "dropped", "promoted"] })).toEqual([
			"d",
			"c",
			"b",
			"a",
		]);
	});

	test("only open ideas drop or promote, only dropped ones restore", () => {
		const { ideas, features, roadmaps } = setup();
		ideas.create({ title: "a" });
		expect(errorCode(() => ideas.restore("I-1"))).toBe("conflict");
		expect(ideas.drop("I-1").status).toBe("dropped");
		expect(errorCode(() => ideas.drop("I-1"))).toBe("conflict");
		expect(errorCode(() => ideas.promote("I-1", { to: "feature" }))).toBe(
			"conflict",
		);
		expect(ideas.restore("I-1").status).toBe("open");
		ideas.promote("I-1", { to: "feature" });
		for (const again of [
			() => ideas.promote("I-1", { to: "roadmap" }),
			() => ideas.drop("I-1"),
			() => ideas.restore("I-1"),
		]) {
			expect(errorCode(again)).toBe("conflict");
		}
		expect(features.list()).toHaveLength(1);
		expect(roadmaps.list()).toEqual([]);
	});

	test("promote carries text and project over; both ends follow later moves", () => {
		const { ideas, features, roadmaps } = setup();
		roadmaps.create({ title: "r", project: "ur" });
		features.create({ title: "other", project: "gs" });
		ideas.create({ title: "x" });
		ideas.create({ title: "wind", body: "board", project: "gs" });
		ideas.create({ title: "big" });
		expect(
			ideas.promote("gs-I1", { to: "feature", roadmap: "ur-R1" }),
		).toMatchObject({ status: "promoted", promoted_to: "gs-F2" });
		expect(features.get("gs-F2")).toMatchObject({
			title: "wind",
			body: "board",
			project: "gs",
			roadmap: "ur-R1",
			status: "backlog",
			idea: "gs-I1",
		});
		expect(ideas.promote("I-2", { to: "roadmap" }).promoted_to).toBe("R-1");
		expect(roadmaps.get("R-1")).toMatchObject({ project: null, idea: "I-2" });
		expect(features.get("gs-F1").idea).toBeNull();
		expect(roadmaps.get("ur-R1").idea).toBeNull();

		features.update("gs-F2", { project: null });
		roadmaps.update("R-1", { project: "ur" });
		expect(ideas.get("gs-I1").promoted_to).toBe("F-1");
		expect(ideas.get("I-2").promoted_to).toBe("ur-R2");
		ideas.update("gs-I1", { project: "ur" });
		expect(features.list({ general: true })[0]?.idea).toBe("ur-I1");
	});

	test("a general idea stays general when promoted into a project's roadmap", () => {
		const { ideas, features, roadmaps } = setup();
		roadmaps.create({ title: "r", project: "gs" });
		ideas.create({ title: "a" });
		ideas.promote("I-1", { to: "feature", roadmap: "gs-R1" });
		expect(features.list()).toEqual([
			expect.objectContaining({ id: "F-1", project: null, roadmap: "gs-R1" }),
		]);
	});

	test("the schema refuses promoted without a target, and a target otherwise", () => {
		const { db, ideas, features } = setup();
		ideas.create({ title: "a" });
		features.create({ title: "f" });
		for (const change of ["status = 'promoted'", "feature_id = 1"]) {
			expect(() => db.prepare(`UPDATE idea SET ${change}`).run()).toThrow(
				/CHECK constraint failed/,
			);
		}
		db.prepare("UPDATE idea SET status = 'promoted', feature_id = 1").run();
	});

	test("a promotion that fails at either step leaves nothing behind", () => {
		const { db, ideas, features } = setup();
		ideas.create({ title: "a" });
		expect(
			errorCode(() => ideas.promote("I-1", { to: "feature", roadmap: "R-9" })),
		).toBe("invalid_argument");
		db.exec(
			"CREATE TRIGGER boom BEFORE UPDATE ON idea BEGIN SELECT RAISE(ABORT, 'boom'); END",
		);
		expect(() => ideas.promote("I-1", { to: "feature" })).toThrow(/boom/);
		expect(features.list()).toEqual([]);
		expect(ideas.get("I-1").status).toBe("open");
		db.exec("DROP TRIGGER boom");
		expect(ideas.promote("I-1", { to: "feature" }).promoted_to).toBe("F-1");
	});

	test("ideas never show among tickets, features or roadmaps", () => {
		const { ideas, features, roadmaps, tickets } = setup();
		ideas.create({ title: "a", project: "gs" });
		expect(features.list()).toEqual([]);
		expect(roadmaps.list()).toEqual([]);
		expect(tickets.list({ all: true })).toEqual([]);
		for (const get of [features, roadmaps, tickets]) {
			expect(errorCode(() => get.get("gs-I1"))).toBe("not_found");
		}
	});

	test("deleting a project keeps promoted links", () => {
		const { ideas, features, projects } = setup();
		ideas.create({ title: "a", project: "gs" });
		ideas.promote("gs-I1", { to: "feature" });
		projects.update("gs", { archived: true });
		expect(projects.delete("gs")).toMatchObject({ features: 1, ideas: 1 });
		expect(ideas.get("I-1")).toMatchObject({
			status: "promoted",
			promoted_to: "F-1",
		});
		expect(features.get("F-1").idea).toBe("I-1");
	});
});
