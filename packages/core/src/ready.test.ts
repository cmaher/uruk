import { expect, test } from "vitest";
import { testManagers } from "./testing.js";

test("ready lists open unblocked descendants by priority then rank", () => {
	const { projects, tickets, graph, ready } = testManagers();
	projects.add({ key: "gs" });
	projects.add({ key: "ur" });
	const create = (title: string, parent: string, priority = 2) =>
		tickets.create({ project: "gs", title, parent, priority }).id;

	const epic = tickets.create({ project: "gs", title: "epic" }).id;
	const sub = create("sub", epic);
	const late = create("late", epic);
	const urgent = create("urgent", epic, 0);
	const nested = tickets.create({
		project: "ur",
		title: "nested",
		parent: sub,
	}).id;
	const busy = create("busy", epic);
	const done = create("done", epic);
	const blocker = create("blocker", epic, 4);
	tickets.update(busy, { status: "in_progress" });
	tickets.update(done, { status: "closed" });
	const waiting = create("waiting", epic, 0);
	tickets.update(waiting, { status: "to_verify" });
	graph.addBlock(late, blocker);
	tickets.create({ project: "gs", title: "elsewhere" });

	const titles = () => ready.ready(epic).map((t) => t.title);
	expect(titles()).toEqual(["urgent", "sub", "nested", "blocker"]);
	expect(ready.ready(epic).map((t) => t.id)).toEqual([
		urgent,
		sub,
		nested,
		blocker,
	]);

	tickets.update(blocker, { status: "closed" });
	// Ranks compare across levels: nested (first child of sub) sorts before late.
	expect(titles()).toEqual(["urgent", "sub", "nested", "late"]);
});

test("ready orders by priority, then depth-first tree order", () => {
	const { projects, tickets, ready } = testManagers();
	projects.add({ key: "gs" });
	const create = (title: string, parent: string, priority = 2) =>
		tickets.create({ project: "gs", title, parent, priority }).id;
	const epic = tickets.create({ project: "gs", title: "epic" }).id;
	const x = create("x", epic);
	create("z1", x);
	create("y", epic);
	create("z2", x);
	create("z3", x);
	create("p0", x, 0);
	expect(ready.ready(epic).map((t) => t.title)).toEqual([
		"p0",
		"x",
		"z1",
		"z2",
		"z3",
		"y",
	]);
});
