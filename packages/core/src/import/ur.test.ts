import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { UrukError } from "../errors.js";
import { ProjectManager } from "../projects.js";
import { RepoManager } from "../repos.js";
import { testDb } from "../testing.js";
import { TicketManager } from "../tickets/manager.js";
import { ImportManager } from "./ur.js";

const FIXTURE = readFileSync(
	new URL("../../test/fixtures/ur-export.jsonl", import.meta.url),
	"utf8",
);

function setup() {
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	const importer = new ImportManager(db, projects, tickets);
	return { db, projects, tickets, importer };
}

function error(fn: () => unknown): UrukError {
	try {
		fn();
	} catch (err) {
		if (err instanceof UrukError) return err;
		throw err;
	}
	throw new Error("expected an UrukError");
}

/** Every table's rows, to prove a failed import changed nothing. */
function snapshot(db: ReturnType<typeof testDb>): unknown {
	return ["project", "ticket", "ticket_alias", "edge", "meta", "activity"].map(
		(table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
	);
}

const line = (record: object) => JSON.stringify(record);
const ticket = (fields: object = {}) =>
	line({
		_kind: "ticket",
		id: "ur-abc12",
		project: "ur",
		type: "code",
		status: "open",
		lifecycle_status: "open",
		lifecycle_managed: false,
		priority: 2,
		parent_id: null,
		title: "t",
		body: "",
		branch: null,
		created_at: "2026-01-01T00:00:00Z",
		updated_at: "2026-01-01T00:00:00Z",
		...fields,
	});

describe("ImportManager.importUr", () => {
	test("imports the fixture with counts per kind", () => {
		const { importer } = setup();
		expect(importer.importUr(FIXTURE)).toEqual({
			imported: { projects: 2, tickets: 10, edges: 3, meta: 4, activities: 2 },
			skipped: {
				lifecycle: 2,
				ticket_comments: 1,
				edges_other: 1,
				edges_missing: 1,
				edges_duplicate: 1,
				meta_other: 1,
				meta_missing: 1,
				activities_missing: 1,
				parents_missing: 1,
				kinds_other: 1,
			},
		});
	});

	test("assigns seqs in created_at order, skipping seqs that spell a ur ID", () => {
		const { importer, tickets } = setup();
		importer.importUr(FIXTURE);
		const idOf = (urId: string) => tickets.ticket(tickets.resolve(urId)).id;
		// ur-2 is an imported ID, so seq 2 of project ur is never issued.
		expect(
			["ur-p0q1z", "ur-k3x9a", "ur-2", "gs-mv001", "ur-r7t8y"].map(idOf),
		).toEqual(["ur-1", "ur-3", "ur-4", "ur-5", "ur-6"]);
		expect(
			["gs-a1b2c", "gs-01", "gs-d4e5f", "gs-g6h7i", "gs-j8k9l"].map(idOf),
		).toEqual(["gs-1", "gs-2", "gs-3", "gs-4", "gs-5"]);
		// The next ticket skips past the counter, never reissuing ur-2.
		expect(tickets.create({ project: "ur", title: "new" }).id).toBe("ur-7");
	});

	test("every ur ID resolves to its own ticket, numeric ones included", () => {
		const { importer, tickets } = setup();
		importer.importUr(FIXTURE);
		const titles = Object.fromEntries(
			["ur-2", "gs-01", "gs-mv001", "ur-k3x9a"].map((id) => [
				id,
				tickets.get(id).title,
			]),
		);
		expect(titles).toEqual({
			"ur-2": "Import format design",
			"gs-01": "Spawn wave timer",
			"gs-mv001": "Moved from gs to ur",
			"ur-k3x9a": "Import pipeline",
		});
		// gs-01 is the alias, not the live gs-1.
		expect(tickets.get("gs-1").title).toBe("Wave system");
	});

	test("maps fields, parents, edges, meta and activities", () => {
		const { importer, tickets } = setup();
		importer.importUr(FIXTURE);
		const child = tickets.get("ur-p0q1z");
		expect(child).toMatchObject({
			type: "task",
			status: "closed",
			priority: 0,
			parent: "ur-3",
			branch: "ur-p0q1z",
			created_at: "2026-01-01T09:00:00.123Z",
			updated_at: "2026-01-02T10:00:00.987Z",
		});
		expect(child.edges).toEqual([
			{ kind: "blocks", direction: "outgoing", other: "ur-4" },
		]);
		expect(child.activities).toEqual([
			{
				timestamp: "2026-01-01T09:30:00.250Z",
				author: "workflow",
				message: "Needs a human look",
				meta: { kind: "request-human", severity: "high" },
			},
		]);
		expect(tickets.get("ur-r7t8y").type).toBe("task");
		expect(tickets.get("gs-d4e5f").type).toBe("reminder");
		expect(tickets.get("ur-2").type).toBe("design");
		expect(tickets.get("gs-j8k9l").parent).toBeNull();
		const epic = tickets.get("ur-k3x9a");
		expect(epic.meta).toEqual({ pr_summary: "Adds the import pipeline." });
		expect(epic.edges).toEqual([
			{ kind: "relates_to", direction: "outgoing", other: "gs-1" },
		]);
		expect(epic.children_total).toBe(2);
		// Children rank in created_at order under their parent.
		expect(
			tickets.list({ parent: "gs-a1b2c", all: true }).map((t) => t.title),
		).toEqual(["Spawn wave timer", "Wave difficulty curve"]);
	});

	test("importing twice is a conflict and changes nothing", () => {
		const { db, importer } = setup();
		importer.importUr(FIXTURE);
		const before = snapshot(db);
		const err = error(() => importer.importUr(FIXTURE));
		expect(err.code).toBe("conflict");
		expect(err.message).toMatch(/was already imported/);
		expect(snapshot(db)).toEqual(before);
	});

	test("a ur ID equal to an existing live ID is a conflict", () => {
		const { importer, projects, tickets } = setup();
		projects.add({ key: "ur" });
		tickets.create({ project: "ur", title: "existing" });
		const err = error(() => importer.importUr(ticket({ id: "ur-1" })));
		expect(err.code).toBe("conflict");
		expect(err.message).toBe(
			"ur ticket ur-1 collides with existing uruk ticket ur-1",
		);
	});

	test("per kind, imported plus skipped equals the records in the file", () => {
		const { importer } = setup();
		const { imported: i, skipped: s } = importer.importUr(FIXTURE);
		const records = new Map<string, number>();
		for (const text of FIXTURE.split("\n").filter(Boolean)) {
			const kind = (JSON.parse(text) as { _kind: string })._kind;
			records.set(kind, (records.get(kind) ?? 0) + 1);
		}
		const known = ["ticket", "edge", "meta", "activity", "ticket_comment"];
		expect({
			ticket: i.tickets,
			edge: i.edges + s.edges_other + s.edges_missing + s.edges_duplicate,
			meta: i.meta + s.meta_other + s.meta_missing,
			activity: i.activities + s.activities_missing,
			ticket_comment: s.ticket_comments,
			other: s.kinds_other,
		}).toEqual({
			...Object.fromEntries(known.map((k) => [k, records.get(k) ?? 0])),
			other: [...records]
				.filter(([k]) => !known.includes(k))
				.reduce((sum, [, n]) => sum + n, 0),
		});
	});

	test.each([
		["ticket", "ur-abc12"],
		["activity", "act-1"],
	])(
		"a repeated %s meta key is invalid_argument naming the line",
		(type, entity) => {
			const { db, importer } = setup();
			const meta = (value: string) =>
				line({
					_kind: "meta",
					entity_id: entity,
					entity_type: type,
					key: "k",
					value,
				});
			const activity = line({
				_kind: "activity",
				id: "act-1",
				ticket_id: "ur-abc12",
				timestamp: "2026-01-01T00:00:00Z",
				author: "a",
				message: "m",
			});
			const before = snapshot(db);
			const text = [ticket(), activity, meta("1"), meta("2")].join("\n");
			const err = error(() => importer.importUr(text));
			expect(err.code).toBe("invalid_argument");
			expect(err.message).toBe(
				`line 4: duplicate meta key k on ${type} ${entity}`,
			);
			expect(snapshot(db)).toEqual(before);
		},
	);

	test("a failure after writes started rolls everything back", () => {
		const { db, importer } = setup();
		const before = snapshot(db);
		// The second ticket's project key is invalid in uruk.
		const text = [ticket(), ticket({ id: "Bad-1", project: "Bad" })].join("\n");
		const err = error(() => importer.importUr(text));
		expect(err.code).toBe("invalid_argument");
		expect(err.message).toMatch(/ur project Bad/);
		expect(snapshot(db)).toEqual(before);
	});

	test.each([
		["{not json", /^line 2: invalid JSON/],
		[line({ kind: "ticket" }), /^line 2: expected a JSON object with a _kind/],
		[ticket({ priority: 9 }), /^line 2: priority must be 0-4/],
		[ticket({ type: "chore" }), /^line 2: unknown ur ticket type: chore/],
		[ticket({ status: "done" }), /^line 2: unknown ticket status: done/],
		[ticket({ created_at: "yesterday" }), /^line 2: created_at: /],
		[ticket({ title: undefined }), /^line 2: title: /],
	])("rejects bad line %s", (bad, message) => {
		const { importer } = setup();
		const text = `${ticket({ id: "ur-first" })}\n${bad}\n`;
		const err = error(() => importer.importUr(text));
		expect(err.code).toBe("invalid_argument");
		expect(err.message).toMatch(message);
	});

	test("rejects duplicate IDs and parent cycles", () => {
		const { importer } = setup();
		expect(
			error(() => importer.importUr(`${ticket()}\n${ticket()}`)).message,
		).toMatch(/^line 2: duplicate ticket ur-abc12/);
		const cycle = [
			ticket({ id: "ur-a", parent_id: "ur-b" }),
			ticket({ id: "ur-b", parent_id: "ur-a" }),
		].join("\n");
		expect(error(() => importer.importUr(cycle)).message).toMatch(
			/parent cycle/,
		);
	});

	test("adds tickets to an existing project after its roots", () => {
		const { importer, projects, tickets } = setup();
		projects.add({ key: "ur", name: "Ur" });
		tickets.create({ project: "ur", title: "existing" });
		const result = importer.importUr(ticket());
		expect(result.imported.projects).toBe(0);
		expect(tickets.get("ur-abc12").id).toBe("ur-2");
		expect(tickets.list({ projects: ["ur"] }).map((t) => t.title)).toEqual([
			"existing",
			"t",
		]);
		expect(projects.get("ur").name).toBe("Ur");
	});
});
