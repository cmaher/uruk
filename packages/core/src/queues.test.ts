import { describe, expect, test } from "vitest";
import { errorCode, testManagers } from "./testing.js";

function setup() {
	const m = testManagers();
	m.projects.add({ key: "gs" });
	m.projects.add({ key: "ur" });
	const make = (title: string, project = "gs") =>
		m.tickets.create({ project, title }).id;
	return { ...m, make };
}

const ids = (items: { id: string }[]) => items.map((i) => i.id);

describe("add and order", () => {
	test("appends, and places first / before / after", () => {
		const { queues, make } = setup();
		const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((t) => make(t));
		queues.add("main", [a as string, b as string]);
		queues.add("main", [c as string], { first: true });
		expect(ids(queues.list("main"))).toEqual([c, a, b]);
		queues.add("main", [d as string], { before: b as string });
		queues.add("main", [e as string], { after: c as string });
		expect(ids(queues.list("main"))).toEqual([c, e, a, d, b]);
		expect(queues.list("main").map((i) => i.position)).toEqual([1, 2, 3, 4, 5]);
	});

	test("several refs keep their order at every place", () => {
		const { queues, make } = setup();
		const [a, b, x, y, z, p, q, r, s] = "abxyzpqrs"
			.split("")
			.map((t) => make(t));
		queues.add("main", [a as string, b as string]);
		queues.add("main", [x as string, y as string], { before: b as string });
		queues.add("main", [z as string, p as string], { after: a as string });
		queues.add("main", [q as string, r as string, s as string], {
			first: true,
		});
		expect(ids(queues.list("main"))).toEqual([q, r, s, a, z, p, x, y, b]);
	});

	test("first on an empty queue just adds", () => {
		const { queues, make } = setup();
		const a = make("a");
		queues.add("main", [a], { first: true });
		expect(ids(queues.list("main"))).toEqual([a]);
	});

	test("a duplicate conflicts with its position; nothing is added", () => {
		const { queues, make } = setup();
		const [a, b, c] = ["a", "b", "c"].map((t) => make(t)) as string[];
		queues.add("main", [a as string, b as string]);
		expect(
			errorCode(() => queues.add("main", [c as string, b as string])),
		).toBe("conflict");
		expect(() => queues.add("main", [b as string])).toThrow(
			`${b} is already in queue main at position 2; use move`,
		);
		expect(
			errorCode(() => queues.add("main", [c as string, c as string])),
		).toBe("conflict");
		expect(ids(queues.list("main"))).toEqual([a, b]);
	});

	test("closed, unknown and badly named are refused", () => {
		const { queues, tickets, make } = setup();
		const a = make("a");
		const done = make("done");
		tickets.update(done, { status: "closed" });
		expect(errorCode(() => queues.add("main", [done]))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => queues.add("main", [a, "gs-999"]))).toBe(
			"not_found",
		);
		expect(queues.list("main")).toEqual([]);
		for (const name of ["Main", "-x", "", "a_b", "x".repeat(33)]) {
			expect(errorCode(() => queues.add(name, [a]))).toBe("invalid_argument");
			expect(errorCode(() => queues.list(name))).toBe("invalid_argument");
		}
		queues.add("x".repeat(32), [a]);
	});
});

describe("remove and move", () => {
	test("remove, and not_found when not queued", () => {
		const { queues, make } = setup();
		const [a, b] = [make("a"), make("b")] as string[];
		queues.add("main", [a as string]);
		expect(errorCode(() => queues.remove("main", [b as string]))).toBe(
			"not_found",
		);
		expect(
			errorCode(() => queues.remove("main", [a as string, b as string])),
		).toBe("not_found");
		expect(ids(queues.list("main"))).toEqual([a]);
		queues.remove("main", [a as string]);
		expect(queues.list("main")).toEqual([]);
		expect(queues.names()).toEqual([]);
	});

	test("move to first, before, after; both ends must be queued", () => {
		const { queues, make } = setup();
		const [a, b, c, out] = ["a", "b", "c", "out"].map((t) =>
			make(t),
		) as string[];
		queues.add("main", [a as string, b as string, c as string]);
		queues.move("main", c as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([c, a, b]);
		queues.move("main", c as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([c, a, b]);
		queues.move("main", c as string, { after: a as string });
		expect(ids(queues.list("main"))).toEqual([a, c, b]);
		queues.move("main", b as string, { before: a as string });
		expect(ids(queues.list("main"))).toEqual([b, a, c]);
		expect(
			errorCode(() => queues.move("main", out as string, { first: true })),
		).toBe("not_found");
		expect(
			errorCode(() =>
				queues.move("main", a as string, { after: out as string }),
			),
		).toBe("not_found");
	});

	test("first skips hidden closed items at the front", () => {
		const { queues, tickets, make } = setup();
		const [a, b, c] = ["a", "b", "c"].map((t) => make(t)) as string[];
		queues.add("main", [a as string, b as string, c as string]);
		tickets.update(a as string, { status: "closed" });
		queues.move("main", c as string, { first: true });
		expect(ids(queues.list("main"))).toEqual([c, b]);
		tickets.update(a as string, { status: "open" });
		expect(ids(queues.list("main"))).toEqual([a, c, b]);
	});
});

describe("visibility and scope", () => {
	test("closed tickets hide, show with all, and reappear in place on reopen", () => {
		const { queues, tickets, make } = setup();
		const [a, b, c] = ["a", "b", "c"].map((t) => make(t)) as string[];
		queues.add("main", [a as string, b as string, c as string]);
		tickets.update(b as string, { status: "closed" });
		expect(ids(queues.list("main"))).toEqual([a, c]);
		expect(ids(queues.list("main", { all: true }))).toEqual([a, b, c]);
		expect(queues.names()).toEqual([{ name: "main", items: 2 }]);
		tickets.update(b as string, { status: "open" });
		expect(ids(queues.list("main"))).toEqual([a, b, c]);
	});

	test("deleting a ticket removes its items", () => {
		const { queues, db, make } = setup();
		const a = make("a");
		queues.add("main", [a]);
		db.prepare("DELETE FROM ticket").run();
		expect(queues.list("main", { all: true })).toEqual([]);
	});

	test("tickets from two projects in one queue; queues are independent", () => {
		const { queues, make } = setup();
		const a = make("a");
		const u = make("u", "ur");
		queues.add("main", [a, u]);
		queues.add("other", [u]);
		expect(queues.list("main").map((i) => i.project)).toEqual(["gs", "ur"]);
		expect(ids(queues.list("other"))).toEqual([u]);
		queues.remove("other", [u]);
		expect(ids(queues.list("main"))).toEqual([a, u]);
		queues.add("other", [a]);
		expect(queues.names()).toEqual([
			{ name: "main", items: 2 },
			{ name: "other", items: 1 },
		]);
	});
});
