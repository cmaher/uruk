import { describe, expect, test } from "vitest";
import { errorCode, testManagers } from "../testing.js";

function setup() {
	const m = testManagers();
	for (const key of ["gs", "ur"]) m.projects.add({ key });
	return m;
}

const kinds = ["features", "roadmaps", "ideas"] as const;
const letter = { features: "F", roadmaps: "R", ideas: "I" } as const;

describe.each(kinds)("%s in projects", (kind) => {
	const L = letter[kind];

	test("each project and general count from 1", () => {
		const items = setup()[kind];
		const id = (project?: string | null) =>
			items.create({ title: "x", project }).id;
		expect([id("gs"), id("gs"), id("ur"), id(), id(null)]).toEqual([
			`gs-${L}1`,
			`gs-${L}2`,
			`ur-${L}1`,
			`${L}-1`,
			`${L}-2`,
		]);
		expect(errorCode(() => id("nope"))).toBe("not_found");
		expect(items.get(`GS-${L.toLowerCase()}2`)).toMatchObject({
			id: `gs-${L}2`,
			project: "gs",
		});
		expect(items.get(`${L}-1`).project).toBeNull();
		for (const ref of ["gs-1", `gs-${L}3`, `gs-${L}`, `${L}1`, `gs${L}1`]) {
			expect(errorCode(() => items.get(ref))).toBe("not_found");
		}
	});

	test("a move renumbers, keeps every old ID and never reuses a number", () => {
		const items = setup()[kind];
		items.create({ title: "a", project: "gs" });
		const before = items.get(`gs-${L}1`);
		expect(items.update(`gs-${L}1`, { project: "ur", title: "b" })).toEqual({
			...before,
			id: `ur-${L}1`,
			project: "ur",
			title: "b",
			updated_at: expect.any(String),
		});
		expect(items.update(`gs-${L}1`, { project: null }).id).toBe(`${L}-1`);
		expect(items.update(`${L}-1`, { project: "gs" }).id).toBe(`gs-${L}2`);
		for (const ref of [`GS-${L}1`, `ur-${L}1`, `${L.toLowerCase()}-1`]) {
			expect(items.get(ref).id).toBe(`gs-${L}2`);
		}
		const next = (project: string | null) =>
			items.create({ title: "n", project }).id;
		expect([next("gs"), next("ur"), next(null)]).toEqual([
			`gs-${L}3`,
			`ur-${L}2`,
			`${L}-2`,
		]);
	});

	test("moving to the same place changes nothing", () => {
		const { db, ...m } = setup();
		const items = m[kind];
		items.create({ title: "a", project: "gs" });
		items.create({ title: "b" });
		db.prepare(`UPDATE ${kind.slice(0, -1)} SET updated_at = 'then'`).run();
		for (const [ref, project] of [
			[`gs-${L}1`, "gs"],
			[`${L}-1`, null],
		] as const) {
			const before = items.get(ref);
			expect(items.update(ref, { project })).toEqual(before);
			expect(before.updated_at).toBe("then");
		}
		expect(items.create({ title: "c", project: "gs" }).id).toBe(`gs-${L}2`);
	});

	test("list filters by project or general, not both", () => {
		const items = setup()[kind];
		items.create({ title: "a", project: "gs" });
		items.create({ title: "b", project: "ur" });
		items.create({ title: "c" });
		const titles = (query: { project?: string; general?: boolean }) =>
			items
				.list(query)
				.map((i) => i.title)
				.sort();
		expect(titles({})).toEqual(["a", "b", "c"]);
		expect(titles({ general: false })).toEqual(["a", "b", "c"]);
		expect(titles({ project: "gs" })).toEqual(["a"]);
		expect(titles({ general: true })).toEqual(["c"]);
		expect(errorCode(() => titles({ project: "zz" }))).toBe("not_found");
		expect(errorCode(() => titles({ project: "gs", general: true }))).toBe(
			"invalid_argument",
		);
	});

	test("renaming a project keeps old IDs and the count; its old key stays retired", () => {
		const m = setup();
		const items = m[kind];
		items.create({ title: "a", project: "gs" });
		items.create({ title: "b", project: "gs" });
		items.update(`gs-${L}2`, { project: null });
		m.projects.rename("gs", "xx");
		expect(items.get(`gs-${L}1`).id).toBe(`xx-${L}1`);
		expect(items.get(`gs-${L}2`).id).toBe(`${L}-1`);
		expect(items.create({ title: "c", project: "xx" }).id).toBe(`xx-${L}3`);
		expect(errorCode(() => m.projects.add({ key: "gs" }))).toBe("conflict");
		expect(errorCode(() => m.projects.rename("ur", "gs"))).toBe("conflict");
	});

	test("renaming back revives the same IDs", () => {
		const m = setup();
		const items = m[kind];
		items.create({ title: "a", project: "gs" });
		m.projects.rename("gs", "xx");
		items.create({ title: "b", project: "xx" });
		m.projects.rename("xx", "gs");
		expect(items.get(`xx-${L}1`)).toMatchObject({ id: `gs-${L}1`, title: "a" });
		expect(items.get(`xx-${L}2`)).toMatchObject({ id: `gs-${L}2`, title: "b" });
		expect(items.create({ title: "c", project: "gs" }).id).toBe(`gs-${L}3`);
	});

	test("an alias whose number equals the item's general number still retires the key", () => {
		const m = setup();
		m[kind].create({ title: "a", project: "gs" });
		m[kind].update(`gs-${L}1`, { project: null });
		expect(m[kind].get(`gs-${L}1`).id).toBe(`${L}-1`);
		m.projects.rename("gs", "xx");
		expect(errorCode(() => m.projects.add({ key: "gs" }))).toBe("conflict");
	});

	test("deleting a project makes its items general, frees the key and reuses no number", () => {
		const m = setup();
		m.projects.add({ key: "gs-x" });
		const items = m[kind];
		items.create({ title: "general" });
		items.create({ title: "was general" });
		items.update(`${L}-2`, { project: "gs" }); // gs-1, alias -2
		items.create({ title: "own", project: "gs" });
		items.create({ title: "away", project: "gs" });
		items.update(`gs-${L}3`, { project: "ur" });
		items.create({ title: "other key", project: "gs-x" });
		items.update(`gs-x-${L}1`, { project: "ur" });
		m.projects.update("gs", { archived: true });
		const counts = m.projects.deletion("gs");
		expect(counts).toMatchObject({ [kind]: 2, aliases: 1 });
		expect(m.projects.delete("gs")).toEqual(counts);

		expect(items.get(`${L}-2`)).toMatchObject({
			id: `${L}-3`,
			title: "was general",
			project: null,
		});
		expect(items.get(`${L}-4`).title).toBe("own");
		expect(items.get(`ur-${L}1`).title).toBe("away");
		expect(items.get(`gs-x-${L}1`).title).toBe("other key");
		for (const n of [1, 2, 3]) {
			expect(errorCode(() => items.get(`gs-${L}${n}`))).toBe("not_found");
		}
		// ur would bring its own number 1 to a key that already issued it.
		expect(errorCode(() => m.projects.rename("ur", "gs"))).toBe("conflict");
		m.projects.add({ key: "gs" });
		expect(items.create({ title: "new", project: "gs" }).id).toBe(`gs-${L}4`);
	});
});

test("a rename onto a deleted key continues past the higher count", () => {
	const m = setup();
	for (const title of ["a", "b", "c"]) {
		m.features.create({ title, project: "gs" });
	}
	m.projects.update("gs", { archived: true });
	m.projects.delete("gs");
	m.features.create({ title: "d", project: "ur" });
	m.features.update("ur-F1", { project: null });
	m.projects.rename("ur", "gs");
	expect(m.features.create({ title: "e", project: "gs" }).id).toBe("gs-F4");
});

test.each(["features", "roadmaps"] as const)(
	"%s list combines the project and status filters",
	(kind) => {
		const items = setup()[kind];
		items.create({ title: "a", project: "gs", status: "planned" });
		items.create({ title: "b", project: "ur", status: "planned" });
		items.create({ title: "c", project: "ur" });
		items.create({ title: "d", status: "planned" });
		const titles = (query: Parameters<typeof items.list>[0]) =>
			items.list(query).map((i) => i.title);
		expect(titles({ project: "ur", status: ["planned"] })).toEqual(["b"]);
		expect(titles({ general: true, status: ["planned"] })).toEqual(["d"]);
		expect(titles({ project: "gs", status: ["backlog"] })).toEqual([]);
	},
);

describe.each(["feature", "roadmap", "idea"] as const)(
	"%s numbers",
	(table) => {
		test("the schema refuses a duplicate in one project and among general items", () => {
			const { db } = setup();
			const insert = (project: number | null, seq: number) =>
				table === "idea"
					? db
							.prepare(
								"INSERT INTO idea (project_id, seq, title, created_at, updated_at) VALUES (?, ?, 't', 'x', 'x')",
							)
							.run(project, seq)
					: db
							.prepare(
								`INSERT INTO ${table} (project_id, seq, title, rank) VALUES (?, ?, 't', 'a0')`,
							)
							.run(project, seq);
			for (const project of [1, 2, null]) insert(project, 1);
			for (const project of [1, 2, null]) {
				expect(() => insert(project, 1)).toThrow(/UNIQUE constraint failed/);
				insert(project, 2);
			}
		});
	},
);

describe("contents across projects", () => {
	test("a new item takes its container's project unless told otherwise", () => {
		const { roadmaps, features } = setup();
		roadmaps.create({ title: "top", project: "gs" });
		const parent = "gs-R1";
		expect(roadmaps.create({ title: "sub", parent }).id).toBe("gs-R2");
		expect(features.create({ title: "f", roadmap: parent }).id).toBe("gs-F1");
		expect(
			features.create({ title: "f", roadmap: parent, project: "ur" }),
		).toMatchObject({ id: "ur-F1", roadmap: "gs-R1" });
		expect(
			roadmaps.create({ title: "g", parent, project: null }),
		).toMatchObject({ id: "R-1", parent: "gs-R1" });
	});

	test("moving a roadmap leaves its contents; they show its new ID", () => {
		const { roadmaps, features } = setup();
		roadmaps.create({ title: "top", project: "gs" });
		roadmaps.create({ title: "sub", parent: "gs-R1" });
		features.create({ title: "f", roadmap: "gs-R1" });
		roadmaps.update("gs-R1", { project: "ur" });
		expect(roadmaps.get("gs-R2")).toMatchObject({
			id: "gs-R2",
			parent: "ur-R1",
		});
		expect(features.list({ roadmap: "gs-R1" })).toEqual([
			expect.objectContaining({ id: "gs-F1", roadmap: "ur-R1" }),
		]);
	});

	test("tickets, queries and views take live and old feature IDs", () => {
		const m = setup();
		m.features.create({ title: "f" });
		m.tickets.create({ project: "ur", title: "t", feature: "F-1" });
		m.views.create({ name: "v", query: "feature:F-1" });
		m.features.update("F-1", { project: "gs" });
		m.tickets.create({ project: "gs", title: "t2", feature: "f-1" });
		m.tickets.create({ project: "gs", title: "t3" });
		m.tickets.update("gs-2", { feature: "GS-f1" });
		for (const ref of ["F-1", "gs-F1", "gs-f1"]) {
			expect(m.tickets.list({ feature: ref, all: true })).toHaveLength(3);
			const found = m.tickets.query({
				filters: [{ key: "feature", negated: false, values: [ref] }],
				text: [],
				sort: null,
			});
			expect(found.tickets.map((t) => t.feature)).toEqual([
				"gs-F1",
				"gs-F1",
				"gs-F1",
			]);
		}
	});
});
