import { describe, expect, test } from "vitest";
import { errorCode, testManagers } from "./testing.js";
import { InvalidQueryError, parseTicketQuery } from "./tickets/query.js";

function setup() {
	return testManagers().views;
}

describe("ViewManager", () => {
	test("create assigns V-<seq>, appends rank and stores columns", () => {
		const views = setup();
		const a = views.create({ name: "  Mine ", query: " project:gs " });
		const b = views.create({
			name: "Bugs",
			query: "type:task",
			columns: ["id", "title", "priority"],
		});
		expect(a).toMatchObject({
			id: "V-1",
			name: "Mine",
			query: "project:gs",
			columns: [],
		});
		expect(b.id).toBe("V-2");
		expect(b.columns).toEqual(["id", "title", "priority"]);
		expect(a.rank < b.rank).toBe(true);
		expect(views.list().map((v) => v.id)).toEqual(["V-1", "V-2"]);
	});

	test("get by ID (any case) or exact name", () => {
		const views = setup();
		views.create({ name: "Mine", query: "" });
		expect(views.get("V-1").name).toBe("Mine");
		expect(views.get("v-1").name).toBe("Mine");
		expect(views.get("Mine").id).toBe("V-1");
		expect(errorCode(() => views.get("mine"))).toBe("not_found");
		expect(errorCode(() => views.get("V-9"))).toBe("not_found");
	});

	test("names are required, unique and not ID-shaped", () => {
		const views = setup();
		views.create({ name: "Mine", query: "" });
		views.create({ name: "Other", query: "" });
		expect(errorCode(() => views.create({ name: "Mine", query: "" }))).toBe(
			"conflict",
		);
		expect(errorCode(() => views.create({ name: " ", query: "" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => views.create({ name: "v-3", query: "" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => views.update("Other", { name: "Mine" }))).toBe(
			"conflict",
		);
		expect(views.update("Mine", { name: "Mine" }).name).toBe("Mine");
	});

	test("a bad query is rejected with its span", () => {
		const views = setup();
		try {
			views.create({ name: "Bad", query: "status:open prio:x" });
			expect.unreachable();
		} catch (err) {
			expect(err).toBeInstanceOf(InvalidQueryError);
			const e = err as InvalidQueryError;
			expect(e.code).toBe("invalid_argument");
			expect(e.errors).toEqual([
				{ message: expect.any(String), start: 17, end: 18 },
			]);
		}
		views.create({ name: "Good", query: "status:open" });
		expect(errorCode(() => views.update("Good", { query: '"open' }))).toBe(
			"invalid_argument",
		);
		expect(views.get("Good").query).toBe("status:open");
		expect(views.list()).toHaveLength(1);
	});

	test("columns are validated against the allowed list", () => {
		const views = setup();
		expect(
			errorCode(() =>
				views.create({ name: "x", query: "", columns: ["id", "secret"] }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				views.create({ name: "x", query: "", columns: ["id", "id"] }),
			),
		).toBe("invalid_argument");
		views.create({ name: "x", query: "", columns: ["id"] });
		expect(
			views.update("x", { columns: ["branch", "created"] }).columns,
		).toEqual(["branch", "created"]);
		expect(errorCode(() => views.update("x", { columns: ["nope"] }))).toBe(
			"invalid_argument",
		);
	});

	test("update changes only the given fields", () => {
		const views = setup();
		const v = views.create({ name: "x", query: "is:ready", columns: ["id"] });
		const u = views.update("V-1", { query: "is:blocked" });
		expect(u).toMatchObject({
			id: "V-1",
			name: "x",
			query: "is:blocked",
			columns: ["id"],
			rank: v.rank,
		});
		expect(errorCode(() => views.update("V-2", { name: "y" }))).toBe(
			"not_found",
		);
	});

	test("IDs are never reissued after a delete", () => {
		const views = setup();
		views.create({ name: "a", query: "" });
		views.create({ name: "b", query: "" });
		views.delete("V-2");
		expect(views.create({ name: "c", query: "" }).id).toBe("V-3");
		views.delete("V-1");
		views.delete("V-3");
		expect(views.create({ name: "d", query: "" }).id).toBe("V-4");
	});

	test("only canonical IDs resolve", () => {
		const views = setup();
		views.create({ name: "a", query: "" });
		expect(views.get("v-1").name).toBe("a");
		for (const ref of ["V-01", "V-0", "V-001"]) {
			expect(errorCode(() => views.get(ref))).toBe("not_found");
		}
		expect(errorCode(() => views.create({ name: "V-01", query: "" }))).toBe(
			"invalid_argument",
		);
	});

	test("a query with control characters is rejected", () => {
		const views = setup();
		expect(
			errorCode(() => views.create({ name: "x", query: "a\u0000b" })),
		).toBe("invalid_argument");
		expect(views.list()).toEqual([]);
	});

	test("delete removes the view", () => {
		const views = setup();
		views.create({ name: "x", query: "" });
		views.delete("x");
		expect(views.list()).toEqual([]);
		expect(errorCode(() => views.delete("x"))).toBe("not_found");
	});

	test("rank places a view before or after another", () => {
		const views = setup();
		for (const name of ["a", "b", "c"]) views.create({ name, query: "" });
		const names = () => views.list().map((v) => v.name);
		views.rank("c", { before: "a" });
		expect(names()).toEqual(["c", "a", "b"]);
		views.rank("c", { after: "a" });
		expect(names()).toEqual(["a", "c", "b"]);
		views.rank("V-1", { after: "b" });
		expect(names()).toEqual(["c", "b", "a"]);
		expect(errorCode(() => views.rank("a", { before: "a" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => views.rank("a", { before: "zz" }))).toBe(
			"not_found",
		);
	});

	test("a DB that already has views is only flagged, never seeded", () => {
		const { views, settings } = testManagers();
		views.create({ name: "Mine", query: "" });
		expect(views.seedDefaults()).toEqual([]);
		expect(settings.internal("views_seeded")).toBe("1");
		views.delete("Mine");
		expect(views.seedDefaults()).toEqual([]);
		expect(settings.get()).toEqual({ theme: null });
	});

	test("seedDefaults creates the defaults only when empty", () => {
		const { views, tickets } = testManagers();
		const seeded = views.seedDefaults();
		expect(seeded.map((v) => [v.id, v.name, v.query])).toEqual([
			["V-1", "Epics", "status:open,in_progress,in_review,to_verify is:top"],
			["V-2", "Open", "status:open,in_progress,in_review,to_verify"],
			["V-3", "Ready", "is:ready"],
			["V-4", "Recently closed", "status:closed sort:-updated updated:<14d"],
			["V-5", "To verify", "status:to_verify"],
		]);
		expect(views.seedDefaults()).toEqual([]);
		views.delete("Ready");
		expect(views.seedDefaults()).toEqual([]);
		expect(views.list()).toHaveLength(4);
		// Deleting every view sticks: seeding happens once per DB.
		for (const v of views.list()) views.delete(v.id);
		expect(views.seedDefaults()).toEqual([]);
		expect(views.list()).toEqual([]);
		// Every seeded query runs.
		for (const v of seeded) {
			expect(tickets.query(parseTicketQuery(v.query)).total).toBe(0);
		}
	});
});
