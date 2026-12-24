import {
	copyFileSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openDatabase } from "../db.js";
import { createManagers } from "../managers.js";
import { MIGRATIONS_DIR, migrate } from "../migrate.js";
import { errorCode, testClock, testManagers, testSession } from "../testing.js";
import { ftsMatch, InvalidQueryError, parseTicketQuery } from "./query.js";

/**
 * Two projects: gs-1 epic (p1) > gs-2 child (p0, repo api, F-1, meta pr=12)
 * > gs-3 grandchild (in_progress); gs-4 closed (p3, "Login bug"); gs-5
 * blocked by gs-1 (p4); ur-1 (p2, "logging pipeline").
 */
function fixture() {
	const m = testManagers();
	m.projects.add({ key: "gs" });
	m.projects.add({ key: "ur" });
	m.repos.add("gs", { name: "api" });
	m.features.create({ title: "feature" });
	const create = (input: Parameters<typeof m.tickets.create>[0]) =>
		m.tickets.create(input).id;
	const epic = create({ project: "gs", title: "Epic plan", priority: 1 });
	const child = create({
		project: "gs",
		title: "Child work",
		body: "refactor the parser",
		parent: epic,
		priority: 0,
		repo: "api",
		feature: "F-1",
	});
	const grand = create({ project: "gs", title: "Grandchild", parent: child });
	m.tickets.update(grand, { status: "in_progress" });
	const closed = create({ project: "gs", title: "Login bug", priority: 3 });
	m.tickets.update(closed, { status: "closed" });
	const blocked = create({ project: "gs", title: "Waiting", priority: 4 });
	m.graph.addBlock(blocked, epic);
	const other = create({ project: "ur", title: "logging pipeline" });
	m.meta.set(child, "pr", "12");
	m.meta.set(epic, "pr", "7");
	const q = (text: string) =>
		m.tickets
			.query(parseTicketQuery(text), { limit: 100 })
			.tickets.map((t) => t.id);
	return { ...m, q, ids: { epic, child, grand, closed, blocked, other } };
}

describe("TicketManager.query", () => {
	test("status:to_verify parses and matches only to_verify tickets", () => {
		const { q, tickets } = fixture();
		tickets.update("gs-5", { status: "to_verify" });
		expect(q("status:to_verify")).toEqual(["gs-5"]);
	});

	test("defaults to open, in-progress and in-review, by priority", () => {
		const { q, tickets } = fixture();
		expect(q("")).toEqual(["gs-2", "gs-1", "gs-3", "ur-1", "gs-5"]);
		tickets.update("gs-5", { status: "in_review" });
		expect(q("")).toContain("gs-5");
	});

	test("status, including all and negation", () => {
		const { q } = fixture();
		expect(q("status:closed")).toEqual(["gs-4"]);
		expect(q("status:in_progress,closed")).toEqual(["gs-3", "gs-4"]);
		expect(q("status:all")).toHaveLength(6);
		expect(q("-status:open")).toEqual(["gs-3", "gs-4"]);
	});

	test("project, type and prio comparators", () => {
		const { q, tickets } = fixture();
		expect(q("project:ur")).toEqual(["ur-1"]);
		expect(q("-project:gs")).toEqual(["ur-1"]);
		tickets.update("gs-5", { type: "design" });
		expect(q("type:d")).toEqual(["gs-5"]);
		expect(q("prio:<2")).toEqual(["gs-2", "gs-1"]);
		expect(q("prio:>=2 prio:<=2")).toEqual(["gs-3", "ur-1"]);
		expect(q("prio:0,4")).toEqual(["gs-2", "gs-5"]);
		expect(q("prio:>3")).toEqual(["gs-5"]);
		expect(q("prio:=1")).toEqual(["gs-1"]);
	});

	test("archived projects' tickets show only when a term names a project", () => {
		const { q, projects } = fixture();
		projects.add({ key: "zz" });
		projects.update("ur", { archived: true });
		expect(q("")).toEqual(["gs-2", "gs-1", "gs-3", "gs-5"]);
		expect(q("logging")).toEqual([]);
		expect(q("-project:zz")).toEqual(["gs-2", "gs-1", "gs-3", "gs-5"]);
		expect(q("project:ur")).toEqual(["ur-1"]);
		expect(q("project:gs,ur prio:2")).toEqual(["gs-3", "ur-1"]);
		projects.update("ur", { archived: false });
		expect(q("logging")).toEqual(["ur-1"]);
	});

	test("parent, under and feature terms scope archived projects in", () => {
		const { q, projects, tickets } = fixture();
		tickets.create({ project: "gs", title: "Cross", parent: "ur-1" });
		projects.update("gs", { archived: true });
		expect(q("")).toEqual(["ur-1"]);
		expect(q("parent:gs-1")).toEqual(["gs-2"]);
		expect(q("under:gs-1")).toEqual(["gs-2", "gs-3"]);
		expect(q("feature:F-1")).toEqual(["gs-2"]);
		// An archived child under an active epic.
		expect(q("parent:ur-1")).toEqual(["gs-6"]);
		expect(q("under:ur-1")).toEqual(["gs-6"]);
		// `none` and negated terms pick nothing deliberately.
		expect(q("parent:none")).toEqual(["ur-1"]);
		expect(q("feature:none")).toEqual(["ur-1"]);
		expect(q("-parent:gs-1")).toEqual(["ur-1"]);
	});

	test("feature, parent and repo with none and negation", () => {
		const { q } = fixture();
		expect(q("feature:F-1")).toEqual(["gs-2"]);
		expect(q("-feature:none")).toEqual(["gs-2"]);
		// Negation keeps tickets whose column is NULL.
		expect(q("-feature:F-1")).toEqual(["gs-1", "gs-3", "ur-1", "gs-5"]);
		expect(q("parent:none")).toEqual(["gs-1", "ur-1", "gs-5"]);
		expect(q("parent:gs-1,gs-2")).toEqual(["gs-2", "gs-3"]);
		expect(q("repo:api")).toEqual(["gs-2"]);
		expect(q("-repo:api")).toEqual(["gs-1", "gs-3", "ur-1", "gs-5"]);
		expect(q("repo:none project:gs")).toEqual(["gs-1", "gs-3", "gs-5"]);
		expect(q("repo:nope")).toEqual([]);
	});

	test("under matches all descendants, not the root", () => {
		const { q } = fixture();
		expect(q("under:gs-1")).toEqual(["gs-2", "gs-3"]);
		expect(q("-under:gs-1")).toEqual(["gs-1", "ur-1", "gs-5"]);
		expect(q("under:gs-3")).toEqual([]);
	});

	test("meta by key and key=value", () => {
		const { q } = fixture();
		expect(q("meta:pr")).toEqual(["gs-2", "gs-1"]);
		expect(q("meta:pr=12")).toEqual(["gs-2"]);
		expect(q("meta:pr=7,pr=12")).toEqual(["gs-2", "gs-1"]);
		expect(q("-meta:pr")).toEqual(["gs-3", "ur-1", "gs-5"]);
		expect(q("meta:missing")).toEqual([]);
	});

	test("is:blocked, is:ready and is:top", () => {
		const { q, tickets } = fixture();
		expect(q("is:blocked")).toEqual(["gs-5"]);
		expect(q("is:ready")).toEqual(["gs-2", "gs-1", "ur-1"]);
		expect(q("is:top")).toEqual(["gs-1", "ur-1", "gs-5"]);
		expect(q("is:blocked,top")).toEqual(["gs-1", "ur-1", "gs-5"]);
		expect(q("-is:blocked -is:top")).toEqual(["gs-2", "gs-3"]);
		tickets.update("gs-1", { status: "closed", force: true });
		expect(q("is:blocked")).toEqual([]);
	});

	test("worker: none, quiet and by name, with negation", () => {
		const clock = testClock();
		const m = testManagers(clock);
		m.projects.add({ key: "gs" });
		for (const title of ["a", "b", "c", "d"]) {
			m.tickets.create({ project: "gs", title });
		}
		const q = (text: string) =>
			m.tickets
				.query(parseTicketQuery(text))
				.tickets.map((t) => t.id)
				.sort();
		const s1 = testSession(m, "s1").id;
		const s2 = testSession(m, "s2").id;
		m.tickets.claim("gs-1", s1, { worker: "w1" });
		m.tickets.claim("gs-2", s1, { worker: "helper" });
		m.tickets.claim("gs-3", s1);
		m.tickets.claim("gs-4", s2);
		expect(q("worker:none")).toEqual(["gs-3", "gs-4"]);
		expect(q("worker:w1")).toEqual(["gs-1"]);
		expect(q("worker:W1,helper")).toEqual(["gs-1", "gs-2"]);
		expect(q("-worker:w1 claimed:yes")).toEqual(["gs-2", "gs-3", "gs-4"]);
		expect(q("-worker:none")).toEqual(["gs-1", "gs-2"]);
		expect(q("worker:quiet")).toEqual([]);
		clock.advance(11);
		m.workers.beat(s1, "helper");
		expect(q("worker:quiet")).toEqual(["gs-1"]);
		expect(q("-worker:quiet worker:none")).toEqual(["gs-3", "gs-4"]);
		clock.advance(32);
		m.sessions.heartbeat(s2);
		expect(q("worker:quiet")).toEqual(["gs-1", "gs-2", "gs-3"]);
	});

	test("claimed: and holder: match the claim's session; stale claims count", () => {
		const { q, sessions, tickets } = fixture();
		const register = (harness: string, host: string, id: string) =>
			sessions.register({
				harness,
				harnessSessionId: id,
				host,
				pid: 1,
				cwd: "/w",
			}).id;
		const claude = register("claude", "laptop", "a");
		const agy = register("agy", "desk-wsl", "b");
		tickets.claim("gs-2", claude);
		tickets.claim("gs-3", agy);
		expect(q("claimed:yes")).toEqual(["gs-2", "gs-3"]);
		expect(q("claimed:no")).toEqual(["gs-1", "ur-1", "gs-5"]);
		expect(q("-claimed:yes")).toEqual(q("claimed:no"));
		expect(q("claimed:yes,no")).toHaveLength(5);
		expect(q("holder:agy")).toEqual(["gs-3"]);
		expect(q("holder:DESK-WSL")).toEqual(["gs-3"]);
		expect(q(`holder:claude@laptop#${claude}`)).toEqual(["gs-2"]);
		expect(q("holder:claude@laptop#99 holder:nobody")).toEqual([]);
		expect(q("holder:laptop,agy")).toEqual(["gs-2", "gs-3"]);
		expect(q("-holder:agy claimed:yes")).toEqual(["gs-2"]);
		expect(q("holder:none")).toEqual(q("claimed:no"));
		expect(q("holder:none,agy")).toEqual(["gs-1", "gs-3", "ur-1", "gs-5"]);
		expect(q("-holder:none")).toEqual(["gs-2", "gs-3"]);
	});

	test("relative and absolute dates", () => {
		const { q, db } = fixture();
		const set = db.prepare(
			"UPDATE ticket SET created_at = ?, updated_at = ? WHERE seq = ? AND project_id = (SELECT id FROM project WHERE key = 'gs')",
		);
		const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
		const day = 86_400_000;
		set.run(ago(10 * day), ago(3 * 3_600_000), 1);
		set.run("2026-01-31T23:59:59Z", "2026-01-31T00:00:00Z", 2);
		expect(q("created:>7d project:gs")).toEqual(["gs-2", "gs-1"]);
		expect(q("created:<7d project:gs")).toEqual(["gs-3", "gs-5"]);
		expect(q("updated:<5h project:gs")).not.toContain("gs-2");
		expect(q("updated:>2h project:gs")).toEqual(["gs-2", "gs-1"]);
		expect(q("updated:<=2026-01-31")).toEqual(["gs-2"]);
		expect(q("updated:<=2026-01-30")).toEqual([]);
		expect(q("created:>=2026-02-01 project:gs")).toEqual([
			"gs-1",
			"gs-3",
			"gs-5",
		]);
		expect(q("created:>=2026-01-31,<=2026-01-31 prio:0")).toEqual(["gs-2"]);
	});

	test("sort fields and direction", () => {
		const { q, db } = fixture();
		db.prepare(
			"UPDATE ticket SET created_at = '2026-01-0' || (7 - id) || 'T00:00:00Z'",
		).run();
		expect(q("sort:title")).toEqual(["gs-2", "gs-1", "gs-3", "ur-1", "gs-5"]);
		expect(q("sort:-title")).toEqual(["gs-5", "ur-1", "gs-3", "gs-1", "gs-2"]);
		expect(q("sort:-priority")).toEqual([
			"gs-5",
			"gs-3",
			"ur-1",
			"gs-1",
			"gs-2",
		]);
		expect(q("sort:created project:gs")).toEqual([
			"gs-5",
			"gs-3",
			"gs-2",
			"gs-1",
		]);
		expect(q("sort:-created project:gs")).toEqual([
			"gs-1",
			"gs-2",
			"gs-3",
			"gs-5",
		]);
		expect(q("sort:rank parent:none")).toEqual(["gs-1", "gs-5", "ur-1"]);
		expect(q("sort:-updated")).toHaveLength(5);
	});

	test("free text: prefix words, phrases, ANDed with filters", () => {
		const { q, tickets } = fixture();
		expect(q("log status:all")).toEqual(["ur-1", "gs-4"]);
		expect(q('"login bug" status:all')).toEqual(["gs-4"]);
		expect(q('"log bug" status:all')).toEqual([]);
		expect(q("pars")).toEqual(["gs-2"]);
		expect(q("refactor parser")).toEqual(["gs-2"]);
		expect(q("refactor pipeline")).toEqual([]);
		// The index follows title/body edits and moves.
		tickets.update("gs-2", { title: "Renamed", body: "nothing" });
		expect(q("pars")).toEqual([]);
		expect(q("renamed")).toEqual(["gs-2"]);
		tickets.move("gs-2", "ur");
		expect(q("renamed")).toEqual(["ur-2"]);
		tickets.create({ project: "gs", title: "fresh words" });
		expect(q("fresh")).toEqual(["gs-6"]);
	});

	test('-word and -"phrase" exclude what the term would match', () => {
		const { q } = fixture();
		expect(q("-log status:all")).toEqual(["gs-2", "gs-1", "gs-3", "gs-5"]);
		expect(q('-"login bug" status:all')).not.toContain("gs-4");
		expect(q('-"login bug" status:all')).toContain("ur-1");
		expect(q('-"log bug" status:all')).toHaveLength(6);
		// Each negated term excludes on its own; positives stay ANDed.
		expect(q("-pars -pipeline")).toEqual(["gs-1", "gs-3", "gs-5"]);
		expect(q("log -pipeline status:all")).toEqual(["gs-4"]);
		expect(q("-plan type:task project:gs")).toEqual(["gs-2", "gs-3", "gs-5"]);
		// A dash inside a word stays a positive term.
		expect(q("the-pars")).toEqual(["gs-2"]);
		expect(
			ftsMatch(
				[
					{ value: "a", phrase: false, negated: true },
					{ value: "b c", phrase: true, negated: true },
				],
				"OR",
			),
		).toBe('"a"* OR "b c"');
	});

	test("FTS syntax and SQL in free text is literal", () => {
		const { q, tickets } = fixture();
		const hostile = [
			"' OR 1=1 --",
			"NEAR(a b)",
			"title:x",
			"a* OR b",
			"*",
			"^x",
			"x) OR (y",
			"AND",
			'"\'"',
			"');DROP TABLE ticket;--",
		];
		for (const text of hostile) {
			for (const negated of [false, true]) {
				expect(() =>
					tickets.query({
						filters: [],
						text: [{ value: text, phrase: false, negated }],
						sort: null,
					}),
				).not.toThrow();
			}
		}
		expect(q("OR")).toEqual([]);
		expect(q('"1=1"')).toEqual([]);
		expect(q("status:all")).toHaveLength(6);
		expect(
			ftsMatch([
				{ value: 'a"b', phrase: false, negated: false },
				{ value: "c d", phrase: true, negated: false },
				{ value: "--", phrase: false, negated: false },
			]),
		).toBe('"a""b"* AND "c d"');
		expect(
			ftsMatch([{ value: "**", phrase: false, negated: false }]),
		).toBeNull();
	});

	test("control characters in free text never reach SQLite", () => {
		const { tickets } = fixture();
		const run = (value: string) =>
			tickets
				.query({
					filters: [{ key: "status", negated: false, values: ["all"] }],
					text: [{ value, phrase: false, negated: false }],
					sort: null,
				})
				.tickets.map((t) => t.id);
		expect(run("log\u0000")).toEqual(["ur-1", "gs-4"]);
		// The control character separates the words of one prefix phrase.
		expect(run("the\u001fpars")).toEqual(["gs-2"]);
		expect(run("\u0000\u007f")).toHaveLength(6);
	});

	test("an out-of-range relative date is invalid_argument", () => {
		const { tickets } = fixture();
		for (const amount of [1e12, 36501, -1, 1.5]) {
			expect(
				errorCode(() =>
					tickets.query({
						filters: [
							{
								key: "created",
								negated: false,
								values: [{ kind: "relative", op: "<", amount, unit: "d" }],
							},
						],
						text: [],
						sort: null,
					}),
				),
			).toBe("invalid_argument");
		}
	});

	test("paging: limit, offset and a total over every match", () => {
		const { tickets } = fixture();
		const all = parseTicketQuery("status:all");
		const page = tickets.query(all, { limit: 2, offset: 1 });
		expect(page.total).toBe(6);
		expect(page.tickets.map((t) => t.id)).toEqual(["gs-1", "gs-3"]);
		expect(tickets.query(all, { offset: 6 })).toEqual({
			tickets: [],
			total: 6,
		});
		expect(tickets.query(parseTicketQuery("pipeline")).total).toBe(1);
		expect(errorCode(() => tickets.query(all, { limit: 0 }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => tickets.query(all, { offset: -1 }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => tickets.query(all, { limit: 1.5 }))).toBe(
			"invalid_argument",
		);
	});

	test("unknown refs are not_found", () => {
		const { q } = fixture();
		for (const text of [
			"project:nope",
			"parent:gs-99",
			"under:gs-99",
			"feature:F-9",
		]) {
			expect(errorCode(() => q(text))).toBe("not_found");
		}
	});
});

describe("parseTicketQuery", () => {
	test("throws invalid_argument carrying every span", () => {
		try {
			parseTicketQuery("bogus:1 prio:9");
			expect.unreachable();
		} catch (err) {
			expect(err).toBeInstanceOf(InvalidQueryError);
			const e = err as InvalidQueryError;
			expect(e.code).toBe("invalid_argument");
			expect(e.errors.map((x) => [x.start, x.end])).toEqual([
				[0, 5],
				[13, 14],
			]);
			expect(e.message).toMatch(/unknown key: bogus .*\(at 0-5\)/);
		}
	});
});

describe("query text for the old list filters", () => {
	test("matches tickets.list for each legacy parameter set", () => {
		const { tickets } = fixture();
		const ids = (text: string) =>
			tickets.query(parseTicketQuery(text)).tickets.map((t) => t.id);
		const old = (params: Parameters<typeof tickets.list>[0]) =>
			tickets.list(params).map((t) => t.id);
		const cases: [Parameters<typeof tickets.list>[0], string][] = [
			[{}, "status:open is:top"],
			[{ all: true }, "status:all"],
			[{ project: ["gs"] }, "project:gs status:open is:top"],
			[{ status: ["closed" as const] }, "status:closed is:top"],
			[{ parent: "gs-1" }, "parent:gs-1 status:open"],
			[{ feature: "F-1", all: true }, "feature:F-1 status:all"],
			[
				{ type: "code", project: ["ur"] },
				"type:code project:ur status:open is:top",
			],
			[{ status: ["in_progress" as const], all: true }, "status:in_progress"],
		];
		for (const [params, text] of cases) {
			expect(ids(text)).toEqual(old(params));
		}
	});
});

describe("migration 004", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
	});

	test("applies to a DB holding imported data and indexes it", () => {
		const dir = mkdtempSync(join(tmpdir(), "uruk-query-"));
		dirs.push(dir);
		for (const file of [
			"001_initial.sql",
			"002_brain.sql",
			"003_brain_index.sql",
		]) {
			copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
		}
		const db = openDatabase(":memory:");
		migrate(db, dir);
		const fixtureText = readFileSync(
			new URL("../../test/fixtures/ur-export.jsonl", import.meta.url),
			"utf8",
		);
		// The managers need the current schema: import into one, then copy the rows back.
		const current = testManagers();
		current.importer.importUr(fixtureText);
		for (const [table, columns] of [
			["project", "id, key, name, next_seq"],
			[
				"ticket",
				"id, project_id, seq, parent_id, type, status, priority, rank, title, body, created_at, updated_at",
			],
		] as const) {
			const rows = current.db
				.prepare(`SELECT ${columns} FROM ${table}`)
				.raw()
				.all() as unknown[][];
			const insert = db.prepare(
				`INSERT INTO ${table} (${columns}) VALUES (${columns.replace(/\w+/g, "?")})`,
			);
			db.pragma("foreign_keys = OFF");
			for (const row of rows) insert.run(row);
			db.pragma("foreign_keys = ON");
		}
		const before = db.prepare("SELECT count(*) AS n FROM ticket").get();
		// 004 and every later migration.
		const later = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
		expect(migrate(db)).toBe(later.length - 3);
		expect(db.prepare("SELECT count(*) AS n FROM ticket").get()).toEqual(
			before,
		);
		const { tickets } = createManagers(db);
		const first = db
			.prepare("SELECT title FROM ticket ORDER BY id LIMIT 1")
			.get() as { title: string };
		const word = /[\p{L}\p{N}]+/u.exec(first.title)?.[0] ?? "";
		expect(
			tickets.query(parseTicketQuery(`status:all ${word}`)).total,
		).toBeGreaterThan(0);
		// Throws SQLITE_CORRUPT_VTAB when the index disagrees with ticket.
		expect(() =>
			db
				.prepare(
					"INSERT INTO ticket_fts (ticket_fts, rank) VALUES ('integrity-check', 1)",
				)
				.run(),
		).not.toThrow();
	});
});
