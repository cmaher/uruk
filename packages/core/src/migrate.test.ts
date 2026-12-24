import {
	copyFileSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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
	test("fresh DB gets the latest user_version and every table and index", () => {
		const db = testDb();
		expect(db.pragma("user_version", { simple: true })).toBe(15);
		expect(names(db, "table")).toEqual([
			"activity",
			"agent_message",
			"agent_session",
			"agent_worker",
			"brain",
			"brain_doc",
			"brain_doc_fts",
			"brain_doc_fts_config",
			"brain_doc_fts_data",
			"brain_doc_fts_docsize",
			"brain_doc_fts_idx",
			"brain_link",
			"dream_run",
			"edge",
			"feature",
			"feature_alias",
			"idea",
			"idea_alias",
			"meta",
			"plan_seq",
			"project",
			"queue_item",
			"repo",
			"roadmap",
			"roadmap_alias",
			"ticket",
			"ticket_alias",
			"ticket_claim",
			"ticket_fts",
			"ticket_fts_config",
			"ticket_fts_data",
			"ticket_fts_docsize",
			"ticket_fts_idx",
			"ui_setting",
			"view",
			"view_seq",
		]);
		expect(names(db, "index")).toEqual([
			"agent_message_to_session",
			"agent_message_to_ticket",
			"agent_session_host_pid",
			"agent_worker_session",
			"dream_run_brain",
			"idx_edge_target_kind",
			"idx_feature_project_seq",
			"idx_idea_project_seq",
			"idx_roadmap_project_seq",
			"idx_ticket_feature",
			"idx_ticket_parent",
			"idx_ticket_project_status",
			"queue_item_rank",
			"ticket_claim_session",
		]);
	});

	test("re-running is a no-op", () => {
		const db = testDb();
		expect(migrate(db)).toBe(0);
		expect(db.pragma("user_version", { simple: true })).toBe(15);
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

describe("migrate foreign key handling", () => {
	/** A temp migrations dir holding 001 plus `extra`, and a DB migrated to 001 with linked rows. */
	function seeded(extra: Record<string, string>) {
		const dir = tempDir();
		copyFileSync(
			join(MIGRATIONS_DIR, "001_initial.sql"),
			join(dir, "001_initial.sql"),
		);
		const db = openDatabase(":memory:");
		migrate(db, dir);
		const projectId = insertProject(db);
		const a = insertTicket(db, projectId, 1);
		const b = insertTicket(db, projectId, 2);
		db.prepare(
			"INSERT INTO edge (source_id, target_id, kind) VALUES (?, ?, 'blocks')",
		).run(a, b);
		db.prepare(
			"INSERT INTO meta (ticket_id, key, value) VALUES (?, 'pr', '12')",
		).run(a);
		for (const [file, sql] of Object.entries(extra))
			writeFileSync(join(dir, file), sql);
		return { db, dir };
	}
	const count = (db: ReturnType<typeof testDb>, table: string) =>
		(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

	test("a table rebuild keeps child rows that reference the rebuilt table", () => {
		const { db, dir } = seeded({
			"002_rebuild_ticket.sql": `
				CREATE TABLE ticket_new (
					id INTEGER PRIMARY KEY,
					project_id INTEGER NOT NULL REFERENCES project(id),
					seq INTEGER NOT NULL,
					repo_id INTEGER NULL REFERENCES repo(id),
					feature_id INTEGER NULL REFERENCES feature(id),
					parent_id INTEGER NULL REFERENCES ticket(id),
					type TEXT NOT NULL DEFAULT 'task',
					status TEXT NOT NULL DEFAULT 'open',
					priority INTEGER NOT NULL DEFAULT 2,
					rank TEXT NOT NULL,
					title TEXT NOT NULL,
					body TEXT NOT NULL DEFAULT '',
					branch TEXT NULL,
					created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL,
					UNIQUE (project_id, seq)
				);
				INSERT INTO ticket_new SELECT * FROM ticket;
				DROP TABLE ticket;
				ALTER TABLE ticket_new RENAME TO ticket;`,
		});
		expect(migrate(db, dir)).toBe(1);
		expect(db.pragma("user_version", { simple: true })).toBe(2);
		expect(count(db, "edge")).toBe(1);
		expect(count(db, "meta")).toBe(1);
		expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
	});

	test("a migration leaving a dangling foreign key fails and rolls back", () => {
		const { db, dir } = seeded({
			"002_dangling.sql":
				"INSERT INTO meta (ticket_id, key, value) VALUES (999, 'k', 'v');",
		});
		expect(() => migrate(db, dir)).toThrow(
			/002_dangling\.sql leaves 1 foreign key violation/,
		);
		expect(db.pragma("user_version", { simple: true })).toBe(1);
		expect(count(db, "meta")).toBe(1);
		expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
	});

	test("rejects a migration that sets PRAGMA foreign_keys", () => {
		const { db, dir } = seeded({
			"002_toggle.sql": "PRAGMA foreign_keys = OFF;\nCREATE TABLE x (a TEXT);",
		});
		expect(() => migrate(db, dir)).toThrow(
			/migration 002_toggle\.sql must not set PRAGMA foreign_keys/,
		);
		expect(db.pragma("user_version", { simple: true })).toBe(1);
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

	test("006 adds ui_setting to a v5 database and keeps its data", () => {
		const dir = tempDir();
		for (const file of [
			"001_initial.sql",
			"002_brain.sql",
			"003_brain_index.sql",
			"004_query_views.sql",
			"005_dream.sql",
		]) {
			copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
		}
		const db = openDatabase(join(dir, "uruk.db"));
		migrate(db, dir);
		expect(db.pragma("user_version", { simple: true })).toBe(5);
		insertProject(db);
		expect(migrate(db)).toBe(10);
		expect(db.pragma("user_version", { simple: true })).toBe(15);
		expect(names(db, "table")).toContain("ui_setting");
		expect(db.prepare("SELECT key FROM project").all()).toEqual([
			{ key: "gs" },
		]);
		db.close();
	});

	test("007 adds a null archived_at to every existing project", () => {
		const dir = tempDir();
		for (const file of [
			"001_initial.sql",
			"002_brain.sql",
			"003_brain_index.sql",
			"004_query_views.sql",
			"005_dream.sql",
			"006_ui_settings.sql",
		]) {
			copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
		}
		const db = openDatabase(join(dir, "uruk.db"));
		migrate(db, dir);
		expect(db.pragma("user_version", { simple: true })).toBe(6);
		const projectId = insertProject(db);
		insertTicket(db, projectId, 1);
		expect(migrate(db)).toBe(9);
		expect(db.pragma("user_version", { simple: true })).toBe(15);
		expect(db.prepare("SELECT key, archived_at FROM project").all()).toEqual([
			{ key: "gs", archived_at: null },
		]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM ticket").get()).toEqual({
			n: 1,
		});
		db.close();
	});

	test("008 widens the seeded Open view only while it is unedited", () => {
		const at007 = (views: [string, string][]) => {
			const dir = tempDir();
			for (const file of [
				"001_initial.sql",
				"002_brain.sql",
				"003_brain_index.sql",
				"004_query_views.sql",
				"005_dream.sql",
				"006_ui_settings.sql",
				"007_project_archive.sql",
			]) {
				copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
			}
			const db = openDatabase(join(dir, "uruk.db"));
			migrate(db, dir);
			const insert = db.prepare(
				"INSERT INTO view (seq, name, query, rank, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')",
			);
			views.forEach(([name, query], i) => {
				insert.run(i + 1, name, query, `a${i}`);
			});
			copyFileSync(
				join(MIGRATIONS_DIR, "008_agents.sql"),
				join(dir, "008_agents.sql"),
			);
			expect(migrate(db, dir)).toBe(1);
			const rows = db
				.prepare("SELECT name, query FROM view ORDER BY seq")
				.all();
			db.close();
			return rows;
		};
		expect(
			at007([
				["Open", "status:open,in_progress"],
				["Mine", "status:open,in_progress"],
			]),
		).toEqual([
			{ name: "Open", query: "status:open,in_progress,in_review" },
			{ name: "Mine", query: "status:open,in_progress" },
		]);
		expect(at007([["Open", "status:open,in_progress prio:1"]])).toEqual([
			{ name: "Open", query: "status:open,in_progress prio:1" },
		]);
	});
	test("012 widens unedited Open/Epics views and seeds To verify after the rest", () => {
		const at011 = (views: [string, string][]) => {
			const dir = tempDir();
			for (const file of readdirSync(MIGRATIONS_DIR)) {
				if (!["012", "013", "014", "015"].some((n) => file.startsWith(n))) {
					copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
				}
			}
			const db = openDatabase(join(dir, "uruk.db"));
			migrate(db, dir);
			const insert = db.prepare(
				"INSERT INTO view (seq, name, query, rank, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')",
			);
			views.forEach(([name, query], i) => {
				insert.run(i + 1, name, query, `a${i}`);
			});
			db.prepare("UPDATE view_seq SET next = ?").run(views.length + 1);
			copyFileSync(
				join(MIGRATIONS_DIR, "012_to_verify.sql"),
				join(dir, "012_to_verify.sql"),
			);
			expect(migrate(db, dir)).toBe(1);
			const rows = db
				.prepare("SELECT seq, name, query FROM view ORDER BY rank")
				.all();
			const next = db.prepare("SELECT next FROM view_seq").get();
			db.close();
			return { rows, next };
		};
		const seeded = at011([
			["Epics", "status:open,in_progress,in_review is:top"],
			["Open", "status:open,in_progress,in_review"],
		]);
		expect(seeded.rows).toEqual([
			{
				seq: 1,
				name: "Epics",
				query: "status:open,in_progress,in_review,to_verify is:top",
			},
			{
				seq: 2,
				name: "Open",
				query: "status:open,in_progress,in_review,to_verify",
			},
			{ seq: 3, name: "To verify", query: "status:to_verify" },
		]);
		expect(seeded.next).toEqual({ next: 4 });
		const edited = at011([
			["Epics", "status:open is:top"],
			["Open", "status:open,in_progress,in_review prio:1"],
		]);
		expect(edited.rows.slice(0, 2)).toEqual([
			{ seq: 1, name: "Epics", query: "status:open is:top" },
			{
				seq: 2,
				name: "Open",
				query: "status:open,in_progress,in_review prio:1",
			},
		]);
		// No views (defaults not seeded yet): nothing to add to.
		expect(at011([]).rows).toEqual([]);
	});
});
