import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type Db, openDatabase } from "./db.js";
import { createManagers } from "./managers.js";
import { MIGRATIONS_DIR, migrate } from "./migrate.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/** A DB at version 9 with projects 1 = gs, 2 = ur, 3 = zz (all empty of tickets). */
function at009(): Db {
	const dir = mkdtempSync(join(tmpdir(), "uruk-migrate-"));
	dirs.push(dir);
	for (const file of readdirSync(MIGRATIONS_DIR)) {
		if (file.endsWith(".sql") && file < "010") {
			copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
		}
	}
	const db = openDatabase(":memory:");
	expect(migrate(db, dir)).toBe(9);
	for (const key of ["gs", "ur", "zz"]) {
		db.prepare("INSERT INTO project (key, name) VALUES (?, ?)").run(key, key);
	}
	return db;
}

/** Internal ids are seq + 100, so a mix-up of the two shows. */
function roadmap(db: Db, seq: number, parent: number | null = null): void {
	db.prepare(
		`INSERT INTO roadmap (id, seq, parent_id, title, body, status, rank, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, 'planned', ?, 'c' || ?, 'u' || ?)`,
	).run(
		seq + 100,
		seq,
		parent === null ? null : parent + 100,
		`r${seq}`,
		`rb${seq}`,
		`a0${seq}V`,
		seq,
		seq,
	);
}

/** A feature with one ticket in each project (by id) of `tickets`. */
function feature(
	db: Db,
	seq: number,
	parent: number | null,
	tickets: number[] = [],
): void {
	db.prepare(
		`INSERT INTO feature (id, seq, roadmap_id, title, body, status, rank, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, 'completed', ?, 'c' || ?, 'u' || ?)`,
	).run(
		seq + 100,
		seq,
		parent === null ? null : parent + 100,
		`f${seq}`,
		`fb${seq}`,
		`a0${seq}V`,
		seq,
		seq,
	);
	for (const project of tickets) {
		db.prepare(
			`INSERT INTO ticket (project_id, seq, feature_id, rank, title, created_at, updated_at)
			 VALUES (?1, (SELECT count(*) + 1 FROM ticket WHERE project_id = ?1), ?2, 'a0', 't', 'x', 'x')`,
		).run({ 1: project, 2: seq + 100 });
	}
}

/** Title (kind and old number) -> new ID. */
function mapping(db: Db): Record<string, string> {
	const m = createManagers(db);
	return Object.fromEntries([
		...m.features.list().map((f) => [f.title, f.id]),
		...m.roadmaps.list().map((r) => [r.title, r.id]),
	]);
}

function dump(db: Db, table: string): unknown[] {
	return (
		db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all() as Record<
			string,
			unknown
		>[]
	).map(({ seq, project_id, ...rest }) =>
		table === "ticket" ? { seq, project_id, ...rest } : rest,
	);
}

describe("010 project planning", () => {
	test("places by tickets, then by roadmap or parent, else general; renumbers in old order", () => {
		const db = at009();
		roadmap(db, 9); // gs only, through its child's feature
		roadmap(db, 2, 9); // gs: own feature
		roadmap(db, 3, 2); // no tickets below: inherits gs from 2
		roadmap(db, 4, 3); // inherits through two levels
		roadmap(db, 5); // gs and ur below: general
		roadmap(db, 6, 5); // ur only
		roadmap(db, 7, 5); // no tickets, general parent: general
		roadmap(db, 8); // no tickets, no parent: general
		feature(db, 20, 2, [1, 1]);
		feature(db, 11, 4); // inherits gs
		feature(db, 12, 4, []); // inherits gs
		feature(db, 13, 6, [2]);
		feature(db, 14, 5, [1]); // own tickets win over a general roadmap
		feature(db, 15, 5); // general roadmap
		feature(db, 16, null, [1, 2]); // several projects
		feature(db, 17, null); // nothing to go by
		feature(db, 18, null, [3]);
		migrate(db);
		expect(mapping(db)).toEqual({
			f11: "gs-F1",
			f12: "gs-F2",
			f13: "ur-F1",
			f14: "gs-F3",
			f15: "F-15",
			f16: "F-16",
			f17: "F-17",
			f18: "zz-F1",
			f20: "gs-F4",
			r2: "gs-R1",
			r3: "gs-R2",
			r4: "gs-R3",
			r5: "R-5",
			r6: "ur-R1",
			r7: "R-7",
			r8: "R-8",
			r9: "gs-R4",
		});
	});

	test("one feature with tickets in two projects makes its roadmap general, its empty child too", () => {
		const db = at009();
		roadmap(db, 1);
		roadmap(db, 2, 1);
		feature(db, 1, 1, [1, 2]);
		feature(db, 2, 2);
		migrate(db);
		expect(mapping(db)).toEqual({
			f1: "F-1",
			f2: "F-2",
			r1: "R-1",
			r2: "R-2",
		});
	});

	test("every old ID resolves to its item; nothing but numbers and projects changes", () => {
		const db = at009();
		roadmap(db, 1);
		roadmap(db, 2, 1);
		feature(db, 1, null); // general F-1 beside gs-F1
		feature(db, 5, 2, [1]);
		feature(db, 7, 1, [1]);
		db.prepare(
			"INSERT INTO view (seq, name, query, rank, created_at, updated_at) VALUES (1, 'v', 'feature:F-7', 'a0', 'x', 'x')",
		).run();
		const tables = ["feature", "roadmap", "ticket", "view", "project"];
		const before = tables.map((t) => dump(db, t));
		migrate(db);
		// 012 seeds the To verify view; everything else is untouched.
		db.prepare("DELETE FROM view WHERE name = 'To verify'").run();
		expect(tables.map((t) => dump(db, t))).toEqual(before);
		const m = createManagers(db);
		for (const seq of [1, 5, 7]) {
			expect(m.features.get(`f-${seq}`).title).toBe(`f${seq}`);
		}
		for (const seq of [1, 2]) {
			expect(m.roadmaps.get(`R-${seq}`).title).toBe(`r${seq}`);
		}
		expect(m.features.get("F-7")).toMatchObject({
			id: "gs-F2",
			project: "gs",
			roadmap: "gs-R1",
		});
		expect(m.tickets.get("gs-2").feature).toBe("gs-F2");
		expect(db.pragma("foreign_key_check")).toEqual([]);
	});

	test("counters start past the old maximum (general) and past each project's items", () => {
		const db = at009();
		roadmap(db, 3);
		feature(db, 8, null);
		feature(db, 92, 3, [1]);
		migrate(db);
		const m = createManagers(db);
		const f = (project?: string) => m.features.create({ title: "n", project });
		expect([f().id, f("gs").id, f("ur").id]).toEqual([
			"F-93",
			"gs-F2",
			"ur-F1",
		]);
		expect(m.roadmaps.create({ title: "n" }).id).toBe("R-4");
	});

	test("a project's first new roadmap follows its migrated ones", () => {
		const db = at009();
		roadmap(db, 3);
		roadmap(db, 6);
		feature(db, 1, 3, [1]);
		feature(db, 2, 6, [1]);
		migrate(db);
		const { roadmaps } = createManagers(db);
		expect(
			roadmaps
				.list({ project: "gs" })
				.map((r) => r.id)
				.sort(),
		).toEqual(["gs-R1", "gs-R2"]);
		expect(roadmaps.create({ title: "n", project: "gs" }).id).toBe("gs-R3");
		expect(roadmaps.create({ title: "n", project: "ur" }).id).toBe("ur-R1");
	});

	test("an empty DB starts every sequence at 1", () => {
		const db = at009();
		migrate(db);
		const m = createManagers(db);
		expect(m.features.create({ title: "n" }).id).toBe("F-1");
		expect(m.roadmaps.create({ title: "n", project: "gs" }).id).toBe("gs-R1");
	});

	test("a failure part way leaves the old schema and rows", () => {
		const db = at009();
		feature(db, 5, null, [1]);
		db.exec("CREATE TABLE roadmap_alias (x TEXT)");
		const before = db.prepare("SELECT * FROM feature").all();
		expect(() => migrate(db)).toThrow(/already exists/);
		expect(db.pragma("user_version", { simple: true })).toBe(9);
		expect(db.prepare("SELECT * FROM feature").all()).toEqual(before);
	});
});
