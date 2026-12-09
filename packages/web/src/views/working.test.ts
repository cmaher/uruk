import { describe, expect, it } from "vitest";
import {
	DEFAULT_COLUMNS,
	isModified,
	nextSort,
	projectOf,
	savedWorking,
	setWorking,
	sortOf,
	toggleColumn,
	WorkingStore,
	withProject,
} from "./working.js";

const view = {
	id: "V-1",
	query: "status:open,in_progress",
	columns: [] as const,
};

describe("modified / save / revert state", () => {
	it("a view with no columns shows the defaults", () => {
		expect(savedWorking(view).columns).toEqual(DEFAULT_COLUMNS);
	});

	it("is unmodified for the saved state, including a respelling of the same query", () => {
		expect(isModified(view, savedWorking(view))).toBe(false);
		expect(
			isModified(view, {
				query: "status:open,in_progress  ",
				columns: DEFAULT_COLUMNS,
			}),
		).toBe(false);
		expect(
			isModified(view, {
				query: "priority:1 status:open,in_progress",
				columns: DEFAULT_COLUMNS,
			}),
		).toBe(true);
	});

	it("query, sort and columns each count as a modification", () => {
		const base = savedWorking(view);
		expect(
			isModified(view, { ...base, query: nextSort(base.query, "title") }),
		).toBe(true);
		expect(isModified(view, { ...base, columns: ["id", "title"] })).toBe(true);
		expect(
			isModified(view, { ...base, columns: [...DEFAULT_COLUMNS].reverse() }),
		).toBe(true);
	});

	it("setWorking stores an edit and clears it once it matches the save again", () => {
		const store = new WorkingStore();
		const base = savedWorking(view);
		setWorking(store, view, { ...base, query: "is:ready" });
		expect(store.snapshot().get("V-1")?.query).toBe("is:ready");
		setWorking(store, view, base);
		expect(store.snapshot().has("V-1")).toBe(false);
	});

	it("revert (clear) drops only that tab and notifies", () => {
		const store = new WorkingStore();
		let calls = 0;
		store.subscribe(() => calls++);
		store.set("V-1", { query: "a", columns: ["id"] });
		store.set("V-2", { query: "b", columns: ["id"] });
		store.clear("V-1");
		expect([...store.snapshot().keys()]).toEqual(["V-2"]);
		expect(calls).toBe(3);
	});
});

describe("columns", () => {
	it("toggling keeps the contract's column order", () => {
		expect(toggleColumn(["title", "id"], "status")).toEqual([
			"id",
			"title",
			"status",
		]);
		expect(toggleColumn(["id", "title", "status"], "title")).toEqual([
			"id",
			"status",
		]);
	});
});

describe("project switcher rewrite", () => {
	it("adds, replaces and removes the project term", () => {
		expect(withProject("status:open", "ur")).toBe("status:open project:ur");
		expect(withProject("project:gs status:open", "ur")).toBe(
			"project:ur status:open",
		);
		expect(withProject("project:gs status:open", null)).toBe("status:open");
		expect(withProject("status:open", null)).toBe("status:open");
	});

	it("collapses several project terms (any spelling) into one", () => {
		expect(
			withProject('project:a  "two  words" -project:b status:open', "ur"),
		).toBe('project:ur "two words" status:open');
	});

	it("reads back a single positive project only", () => {
		expect(projectOf("status:open project:ur")).toBe("ur");
		expect(projectOf("project:ur,gs")).toBeNull();
		expect(projectOf("-project:ur")).toBeNull();
		expect(projectOf("status:open")).toBeNull();
	});
});

describe("header sort ↔ query", () => {
	it("cycles ascending, descending, default", () => {
		const q1 = nextSort("status:open", "priority");
		expect(q1).toBe("status:open sort:priority");
		expect(sortOf(q1)).toEqual({ field: "priority", desc: false });
		const q2 = nextSort(q1, "priority");
		expect(q2).toBe("status:open sort:-priority");
		expect(sortOf(q2)).toEqual({ field: "priority", desc: true });
		expect(nextSort(q2, "priority")).toBe("status:open");
	});

	it("a different column replaces the sort in place", () => {
		expect(nextSort("sort:-updated status:open", "title")).toBe(
			"sort:title status:open",
		);
	});
});
