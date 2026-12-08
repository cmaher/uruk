import { expect, test } from "vitest";
import { GraphManager } from "./graph.js";
import { ProjectManager } from "./projects.js";
import { ReadyManager } from "./ready.js";
import { RepoManager } from "./repos.js";
import { testDb } from "./testing.js";
import { TicketManager } from "./tickets/manager.js";

test("ready lists open unblocked descendants by priority then rank", () => {
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	const graph = new GraphManager(db, tickets);
	const ready = new ReadyManager(db, tickets);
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
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	const ready = new ReadyManager(db, tickets);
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
