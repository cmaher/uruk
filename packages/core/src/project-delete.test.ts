import { describe, expect, test } from "vitest";
import type { Db } from "./db.js";
import { errorCode, testManagers } from "./testing.js";

const TABLES = [
	"project",
	"repo",
	"ticket",
	"ticket_alias",
	"edge",
	"meta",
	"activity",
	"feature",
	"roadmap",
	"view",
	"brain",
	"ui_setting",
] as const;
type Row = Record<string, unknown>;
type Dump = Record<(typeof TABLES)[number], Row[]>;

function dump(db: Db): Dump {
	return Object.fromEntries(
		TABLES.map((table) => [
			table,
			db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
		]),
	) as Dump;
}

/**
 * gs (to delete): gs-1 > gs-2, gs-3 moved to ur (alias gs-3), repo app.
 * ur: ur-1 = the moved gs-3, ur-2 child of gs-1, ur-3; repo web.
 * Edges: gs-2 blocks ur-3, gs-1 relates to ur-3, ur-2 relates to ur-3.
 */
function setup() {
	const m = testManagers();
	m.projects.add({ key: "gs" });
	m.projects.add({ key: "ur" });
	m.repos.add("gs", { name: "app" });
	m.repos.add("ur", { name: "web" });
	const feature = m.features.create({ title: "F" });
	m.tickets.create({ project: "gs", title: "alpha", feature: feature.id });
	m.tickets.create({ project: "gs", title: "beta", parent: "gs-1" });
	m.tickets.create({ project: "gs", title: "gs three", repo: "app" });
	m.tickets.move("gs-3", "ur");
	m.tickets.create({ project: "ur", title: "ur child", parent: "gs-1" });
	m.tickets.create({ project: "ur", title: "ur three", repo: "web" });
	m.graph.addBlock("ur-3", "gs-2");
	m.graph.addLink("gs-1", "ur-3");
	m.graph.addLink("ur-2", "ur-3");
	for (const ref of ["gs-1", "gs-2", "ur-3"]) {
		m.meta.set(ref, "k", ref);
		m.activities.add(ref, { author: "a", message: ref });
	}
	m.views.create({ name: "gs view", query: "project:gs" });
	return m;
}

function ids(db: Db, key: string): number[] {
	return (
		db
			.prepare(
				"SELECT t.id FROM ticket t JOIN project p ON p.id = t.project_id WHERE p.key = ?",
			)
			.all(key) as { id: number }[]
	).map((row) => row.id);
}

describe("project delete", () => {
	test("an active project is refused and nothing changes", () => {
		const { db, projects } = setup();
		const before = dump(db);
		expect(errorCode(() => projects.deletion("gs"))).toBe("invalid_argument");
		expect(errorCode(() => projects.delete("gs"))).toBe("invalid_argument");
		expect(errorCode(() => projects.delete("nope"))).toBe("not_found");
		expect(dump(db)).toEqual(before);
	});

	test("removes only the project's rows; other projects keep theirs", () => {
		const m = setup();
		const { db, projects } = m;
		projects.update("gs", { archived: true });
		const own = ids(db, "gs");
		const ur2 = m.tickets.resolve("ur-2");
		const before = dump(db);
		const expected = {
			key: "gs",
			tickets: 2,
			edges: 2,
			activities: 2,
			meta: 2,
			aliases: 1,
			repos: 1,
			unparented: 1,
			features: 0,
			roadmaps: 0,
			ideas: 0,
		};
		expect(projects.deletion("gs")).toEqual(expected);
		expect(projects.delete("gs")).toEqual(expected);

		const isOwn = (id: unknown) => own.includes(id as number);
		const gsId = before.project.find((p) => p.key === "gs")?.id;
		const after = dump(db);
		// The unparented child changes only parent, rank and updated_at.
		const loose = ({ rank, updated_at, ...rest }: Row) => rest;
		expect(after.ticket.map(loose)).toEqual(
			before.ticket
				.filter((t) => !isOwn(t.id))
				.map((t) => loose(t.id === ur2 ? { ...t, parent_id: null } : t)),
		);
		expect(after.ticket.filter((t) => t.id !== ur2)).toEqual(
			before.ticket.filter((t) => !isOwn(t.id) && t.id !== ur2),
		);
		// The detached child gets one activity naming its deleted parent.
		const notes = after.activity.filter((a) => a.author === "uruk");
		expect(notes).toEqual([
			expect.objectContaining({
				ticket_id: ur2,
				message: "parent gs-1 removed: project gs was deleted",
			}),
		]);
		after.activity = after.activity.filter((a) => a.author !== "uruk");
		expect(after).toEqual({
			...before,
			ticket: after.ticket,
			project: before.project.filter((p) => p.id !== gsId),
			repo: before.repo.filter((r) => r.project_id !== gsId),
			ticket_alias: before.ticket_alias.filter(
				(a) => !isOwn(a.ticket_id) && a.alias !== "gs-3",
			),
			edge: before.edge.filter(
				(e) => !isOwn(e.source_id) && !isOwn(e.target_id),
			),
			meta: before.meta.filter((r) => !isOwn(r.ticket_id)),
			activity: before.activity.filter((r) => !isOwn(r.ticket_id)),
		});
		expect(after.edge).toHaveLength(1);
		expect(after.view).toEqual(before.view);
		expect(after.feature).toEqual(before.feature);

		// No orphans anywhere, and the full-text index has no stale rows.
		expect(db.pragma("foreign_key_check")).toEqual([]);
		expect(() =>
			db
				.prepare(
					"INSERT INTO ticket_fts (ticket_fts) VALUES ('integrity-check')",
				)
				.run(),
		).not.toThrow();
		expect(
			db
				.prepare(
					"SELECT rowid FROM ticket_fts WHERE ticket_fts MATCH 'alpha OR beta'",
				)
				.all(),
		).toEqual([]);

		// Old IDs are gone, the moved ticket keeps its new ID, the key is free.
		expect(errorCode(() => m.tickets.resolve("gs-1"))).toBe("not_found");
		expect(errorCode(() => m.tickets.resolve("gs-3"))).toBe("not_found");
		expect(m.tickets.get("ur-1").title).toBe("gs three");
		expect(m.tickets.get("ur-2").parent).toBeNull();
		projects.add({ key: "gs" });
		expect(m.tickets.create({ project: "gs", title: "again" }).id).toBe("gs-1");
	});

	test("a failure mid-delete rolls everything back", () => {
		const { db, projects } = setup();
		projects.update("gs", { archived: true });
		db.exec(
			"CREATE TRIGGER boom BEFORE DELETE ON project BEGIN SELECT RAISE(ABORT, 'boom'); END",
		);
		const before = dump(db);
		expect(() => projects.delete("gs")).toThrow(/boom/);
		expect(dump(db)).toEqual(before);
	});
});
