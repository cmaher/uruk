import { afterEach, describe, expect, test, vi } from "vitest";
import { ActivityManager } from "../activities.js";
import { UrukError } from "../errors.js";
import { GraphManager } from "../graph.js";
import { MetaManager } from "../meta.js";
import { ProjectManager } from "../projects.js";
import { RepoManager } from "../repos.js";
import { testDb } from "../testing.js";
import { TicketManager } from "./manager.js";
import { insertAlias } from "./queries.js";

function setup() {
	const db = testDb();
	const projects = new ProjectManager(db);
	const repos = new RepoManager(db, projects);
	const tickets = new TicketManager(db, projects, repos);
	const graph = new GraphManager(db, tickets);
	const meta = new MetaManager(db, tickets);
	const activities = new ActivityManager(db, tickets);
	for (const key of ["gs", "ur", "ox"]) projects.add({ key });
	return { db, projects, repos, tickets, graph, meta, activities };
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

describe("TicketManager.move", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	test("moved tickets get a new updated_at", () => {
		const { tickets } = setup();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		const parent = tickets.create({ project: "gs", title: "p" });
		tickets.create({ project: "gs", title: "c", parent: parent.id });
		vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
		tickets.move(parent.id, "ur");
		expect(tickets.get("ur-1").updated_at).toBe("2026-02-01T00:00:00.000Z");
		expect(tickets.get("ur-2").updated_at).toBe("2026-02-01T00:00:00.000Z");
	});

	test("a key whose aliases name moved tickets cannot be adopted", () => {
		const { tickets, projects } = setup();
		tickets.create({ project: "ur", title: "V" });
		tickets.create({ project: "gs", title: "T" });
		tickets.move("gs-1", "ur");
		projects.rename("gs", "gx");
		// T is in ur now (as ur-2): adopting "gs" would make gs-1 name nothing
		// live while its alias still names T at a different seq.
		expect(code(() => projects.rename("ur", "gs"))).toBe("conflict");
		expect(tickets.get("gs-1").title).toBe("T");
	});
	test("moves a parent with its children, keeping every reference attached", () => {
		const { tickets, graph, meta, activities, repos } = setup();
		repos.add("gs", { name: "app", path: "app" });
		// Burn ur-1 so target seqs differ from source seqs.
		tickets.create({ project: "ur", title: "existing" });
		const parent = tickets.create({
			project: "gs",
			title: "parent",
			repo: "app",
		});
		const child = tickets.create({
			project: "gs",
			title: "child",
			parent: parent.id,
		});
		const grandchild = tickets.create({
			project: "gs",
			title: "gc",
			parent: child.id,
		});
		const blocker = tickets.create({ project: "gs", title: "blocker" });
		const linked = tickets.create({ project: "ox", title: "linked" });
		graph.addBlock(parent.id, blocker.id);
		graph.addBlock(child.id, grandchild.id);
		graph.addLink(parent.id, linked.id);
		meta.set(parent.id, "k", "v");
		meta.set(child.id, "c", "1");
		activities.add(parent.id, { author: "me", message: "hello" });

		const result = tickets.move(parent.id, "ur");

		expect(result.moved).toEqual([
			{ from: "gs-1", to: "ur-2" },
			{ from: "gs-2", to: "ur-3" },
			{ from: "gs-3", to: "ur-4" },
		]);
		const moved = tickets.get("ur-2");
		expect(moved).toMatchObject({
			title: "parent",
			project: "ur",
			repo: null,
			children_total: 1,
			blocked: true,
			meta: { k: "v" },
		});
		expect(moved.edges).toEqual([
			{ kind: "blocks", direction: "incoming", other: "gs-4" },
			{ kind: "relates_to", direction: "outgoing", other: "ox-1" },
		]);
		expect(moved.activities.map((a) => a.message)).toEqual(["hello"]);
		const movedChild = tickets.get("ur-3");
		expect(movedChild).toMatchObject({ parent: "ur-2", meta: { c: "1" } });
		expect(movedChild.edges).toEqual([
			{ kind: "blocks", direction: "incoming", other: "ur-4" },
		]);
		expect(tickets.get("ur-4").parent).toBe("ur-3");
		expect(tickets.get("gs-4").edges).toEqual([
			{ kind: "blocks", direction: "outgoing", other: "ur-2" },
		]);
	});

	test("old IDs resolve through aliases after the move", () => {
		const { tickets } = setup();
		const parent = tickets.create({ project: "gs", title: "parent" });
		const child = tickets.create({
			project: "gs",
			title: "child",
			parent: parent.id,
		});
		tickets.move(parent.id, "ur");
		expect(tickets.get("gs-1").id).toBe("ur-1");
		expect(tickets.get(child.id).id).toBe("ur-2");
		// Moving again keeps the oldest alias and adds the newer one.
		tickets.move("ur-1", "ox");
		expect(tickets.get("gs-1").id).toBe("ox-1");
		expect(tickets.get("ur-1").id).toBe("ox-1");
		expect(tickets.get("gs-2").id).toBe("ox-2");
	});

	test("aliases from moves and renames all keep naming the ticket", () => {
		const { tickets, projects } = setup();
		tickets.create({ project: "gs", title: "a" });
		tickets.move("gs-1", "ur");
		projects.rename("ur", "uu");
		tickets.move("uu-1", "ox");
		expect(tickets.get("ur-1").id).toBe("ox-1");
		expect(tickets.get("uu-1").id).toBe("ox-1");
		expect(tickets.get("gs-1").id).toBe("ox-1");
	});

	test("moving a ticket whose current ID is already an alias succeeds", () => {
		const { tickets, projects } = setup();
		tickets.create({ project: "gs", title: "a" });
		projects.rename("gs", "gx");
		projects.rename("gx", "gs");
		expect(tickets.move("gs-1", "ur").moved).toEqual([
			{ from: "gs-1", to: "ur-1" },
		]);
		expect(tickets.get("gx-1").id).toBe("ur-1");
		expect(tickets.get("gs-1").id).toBe("ur-1");
	});

	test("moving into a project never reuses a seq a source ticket held", () => {
		const { tickets } = setup();
		tickets.create({ project: "gs", title: "a" });
		tickets.move("gs-1", "ur");
		tickets.move("ur-1", "gs");
		expect(tickets.get("gs-1").id).toBe("gs-2");
		expect(tickets.get("ur-1").id).toBe("gs-2");
	});

	test("descendants in a third project stay put", () => {
		const { tickets } = setup();
		const parent = tickets.create({ project: "gs", title: "parent" });
		const foreign = tickets.create({
			project: "ox",
			title: "f",
			parent: parent.id,
		});
		const under = tickets.create({
			project: "gs",
			title: "u",
			parent: foreign.id,
		});
		const result = tickets.move(parent.id, "ur");
		expect(result.moved.map((m) => m.from)).toEqual(["gs-1", "gs-2"]);
		expect(tickets.get(foreign.id)).toMatchObject({
			id: "ox-1",
			parent: "ur-1",
		});
		expect(tickets.get(under.id)).toMatchObject({ id: "ur-2", parent: "ox-1" });
	});

	test("children: false moves only the ticket", () => {
		const { tickets } = setup();
		const parent = tickets.create({ project: "gs", title: "parent" });
		const child = tickets.create({
			project: "gs",
			title: "child",
			parent: parent.id,
		});
		expect(tickets.move(parent.id, "ur", { children: false }).moved).toEqual([
			{ from: "gs-1", to: "ur-1" },
		]);
		expect(tickets.get(child.id)).toMatchObject({ id: "gs-2", parent: "ur-1" });
	});

	test("an error mid-move rolls everything back", () => {
		const { db, tickets, projects } = setup();
		const parent = tickets.create({ project: "gs", title: "parent" });
		tickets.create({ project: "gs", title: "c1", parent: parent.id });
		const c2 = tickets.create({
			project: "gs",
			title: "c2",
			parent: parent.id,
		});
		const failId = tickets.resolve(c2.id);
		db.exec(
			`CREATE TRIGGER boom BEFORE UPDATE OF project_id ON ticket WHEN NEW.id = ${failId}
			 BEGIN SELECT RAISE(ABORT, 'boom'); END`,
		);
		const before = db.prepare("SELECT * FROM ticket ORDER BY id").all();
		expect(() => tickets.move(parent.id, "ur")).toThrow("boom");
		expect(db.prepare("SELECT * FROM ticket ORDER BY id").all()).toEqual(
			before,
		);
		expect(db.prepare("SELECT count(*) AS n FROM ticket_alias").get()).toEqual({
			n: 0,
		});
		expect(projects.row("ur").next_seq).toBe(1);
		expect(projects.row("gs").next_seq).toBe(4);
	});

	test("rejects a move into the same project or an unknown one", () => {
		const { tickets } = setup();
		tickets.create({ project: "gs", title: "a" });
		expect(code(() => tickets.move("gs-1", "gs"))).toBe("invalid_argument");
		expect(code(() => tickets.move("gs-1", "nope"))).toBe("not_found");
		expect(code(() => tickets.move("gs-9", "ur"))).toBe("not_found");
	});

	test("the source key stays retired for aliases pointing at moved tickets", () => {
		const { tickets, projects } = setup();
		tickets.create({ project: "gs", title: "a" });
		tickets.move("gs-1", "ur");
		projects.rename("gs", "gx");
		expect(code(() => projects.add({ key: "gs" }))).toBe("conflict");
	});
});

describe("insertAlias", () => {
	test("is a no-op for the same ticket and refuses a different one", () => {
		const { db, tickets } = setup();
		tickets.create({ project: "gs", title: "a" });
		tickets.create({ project: "gs", title: "b" });
		const a = tickets.resolve("gs-1");
		const b = tickets.resolve("gs-2");
		insertAlias(db, "old-1", a);
		insertAlias(db, "old-1", a);
		expect(tickets.resolve("old-1")).toBe(a);
		expect(code(() => insertAlias(db, "old-1", b))).toBe("internal");
		expect(tickets.resolve("old-1")).toBe(a);
	});
});
