import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openDatabase } from "./db.js";
import { MIGRATIONS_DIR, migrate } from "./migrate.js";
import { testDb } from "./testing.js";

const tempDirs: string[] = [];
function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "uruk-core-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function names(
	db: ReturnType<typeof testDb>,
	type: "table" | "index",
): string[] {
	const rows = db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name",
		)
		.all(type) as { name: string }[];
	return rows.map((row) => row.name);
}

function insertProject(db: ReturnType<typeof testDb>): number {
	return Number(
		db.prepare("INSERT INTO project (key, name) VALUES ('gs', 'gs')").run()
			.lastInsertRowid,
	);
}

function insertTicket(
	db: ReturnType<typeof testDb>,
	projectId: number,
	seq: number,
): number {
	const now = "2026-01-01T00:00:00Z";
	return Number(
		db
			.prepare(
				"INSERT INTO ticket (project_id, seq, rank, title, created_at, updated_at) VALUES (?, ?, 'a0', 't', ?, ?)",
			)
			.run(projectId, seq, now, now).lastInsertRowid,
	);
}

describe("openDatabase", () => {
	test("enables WAL, foreign keys and busy timeout", () => {
		const db = openDatabase(join(tempDir(), "uruk.db"));
		expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
		expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
		expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
		db.close();
	});
});

describe("migrate", () => {
	test("fresh DB gets user_version 1 and every table and index", () => {
		const db = testDb();
		expect(db.pragma("user_version", { simple: true })).toBe(1);
		expect(names(db, "table")).toEqual([
			"activity",
			"edge",
			"feature",
			"meta",
			"project",
			"repo",
			"roadmap",
			"ticket",
			"ticket_alias",
		]);
		expect(names(db, "index")).toEqual([
			"idx_edge_target_kind",
			"idx_ticket_feature",
			"idx_ticket_parent",
			"idx_ticket_project_status",
		]);
	});

	test("re-running is a no-op", () => {
		const db = testDb();
		expect(migrate(db)).toBe(0);
		expect(db.pragma("user_version", { simple: true })).toBe(1);
	});

	test("a failing migration rolls back its changes and version bump", () => {
		const dir = tempDir();
		copyFileSync(
			join(MIGRATIONS_DIR, "001_initial.sql"),
			join(dir, "001_initial.sql"),
		);
		writeFileSync(
			join(dir, "002_broken.sql"),
			"CREATE TABLE extra (a TEXT); INSERT INTO missing VALUES (1);",
		);
		const db = openDatabase(":memory:");
		expect(() => migrate(db, dir)).toThrow(/no such table: missing/);
		expect(db.pragma("user_version", { simple: true })).toBe(1);
		expect(names(db, "table")).not.toContain("extra");
	});

	test("rejects gaps in migration numbering", () => {
		const dir = tempDir();
		writeFileSync(join(dir, "001_a.sql"), "CREATE TABLE a (x TEXT);");
		writeFileSync(join(dir, "003_c.sql"), "CREATE TABLE c (x TEXT);");
		expect(() => migrate(openDatabase(":memory:"), dir)).toThrow(
			/out of sequence/,
		);
	});

	test("rejects a DB newer than the code", () => {
		const db = testDb();
		db.pragma("user_version = 99");
		expect(() => migrate(db)).toThrow(/newer than the latest migration/);
	});
});

describe("schema constraints", () => {
	test("ticket with a bad project_id violates the foreign key", () => {
		const db = testDb();
		expect(() => insertTicket(db, 999, 1)).toThrow(
			/FOREIGN KEY constraint failed/,
		);
	});

	test("ticket seq is unique per project", () => {
		const db = testDb();
		const projectId = insertProject(db);
		insertTicket(db, projectId, 1);
		expect(() => insertTicket(db, projectId, 1)).toThrow(
			/UNIQUE constraint failed/,
		);
	});

	test("edge kind is restricted and edges cascade with their ticket", () => {
		const db = testDb();
		const projectId = insertProject(db);
		const a = insertTicket(db, projectId, 1);
		const b = insertTicket(db, projectId, 2);
		const insertEdge = db.prepare(
			"INSERT INTO edge (source_id, target_id, kind) VALUES (?, ?, ?)",
		);
		expect(() => insertEdge.run(a, b, "follows")).toThrow(
			/CHECK constraint failed/,
		);
		insertEdge.run(a, b, "blocks");
		db.prepare("DELETE FROM ticket WHERE id = ?").run(b);
		expect(db.prepare("SELECT COUNT(*) AS n FROM edge").get()).toEqual({
			n: 0,
		});
	});
});
