import { describe, expect, test } from "vitest";
import { errorCode, testManagers } from "../testing.js";
import type { TicketManager } from "./manager.js";

function setup() {
	const { projects, tickets } = testManagers();
	projects.add({ key: "gs" });
	projects.add({ key: "ur" });
	const parent = tickets.create({ project: "gs", title: "p" });
	for (const title of ["a", "b", "c"]) {
		tickets.create({ project: "gs", title, parent: parent.id });
	}
	return { tickets, parent: parent.id };
}

function order(tickets: TicketManager, parent: string): string[] {
	return tickets
		.list({ parent, all: true })
		.sort((x, y) => (x.rank < y.rank ? -1 : 1))
		.map((t) => t.title);
}

describe("TicketManager.rank", () => {
	test("before and after reorder siblings", () => {
		const { tickets, parent } = setup();
		tickets.rank("gs-4", { before: "gs-2" });
		expect(order(tickets, parent)).toEqual(["c", "a", "b"]);
		tickets.rank("gs-4", { after: "gs-2" });
		expect(order(tickets, parent)).toEqual(["a", "c", "b"]);
		tickets.rank("gs-2", { after: "gs-3" });
		expect(order(tickets, parent)).toEqual(["c", "b", "a"]);
		tickets.rank("gs-2", { before: "gs-3" });
		expect(order(tickets, parent)).toEqual(["c", "a", "b"]);
	});

	test("ranks among top-level tickets across projects", () => {
		const { tickets } = setup();
		tickets.create({ project: "ur", title: "top" });
		const ranked = tickets.rank("ur-1", { before: "gs-1" });
		expect(ranked.rank < tickets.get("gs-1").rank).toBe(true);
	});

	test("rejects non-sibling and self anchors", () => {
		const { tickets } = setup();
		tickets.create({ project: "gs", title: "other" });
		expect(errorCode(() => tickets.rank("gs-2", { before: "gs-5" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => tickets.rank("gs-2", { after: "gs-1" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => tickets.rank("gs-2", { after: "gs-2" }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => tickets.rank("gs-2", { after: "gs-99" }))).toBe(
			"not_found",
		);
	});

	test("ranks into the middle of many siblings", () => {
		const { tickets } = setup();
		const parent = tickets.create({ project: "ur", title: "p" });
		for (const title of ["a", "b", "c", "d", "e"]) {
			tickets.create({ project: "ur", title, parent: parent.id });
		}
		tickets.rank("ur-6", { before: "ur-5" });
		expect(order(tickets, parent.id)).toEqual(["a", "b", "c", "e", "d"]);
		tickets.rank("ur-2", { after: "ur-3" });
		expect(order(tickets, parent.id)).toEqual(["b", "a", "c", "e", "d"]);
	});
});
