import { describe, expect, test } from "vitest";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { TicketStatus } from "../model.js";
import { errorCode, testManagers } from "../testing.js";
import type { TicketManager } from "./manager.js";

function setup() {
	const m = testManagers();
	m.projects.add({ key: "gs" });
	m.projects.add({ key: "ur" });
	return m;
}

function block(
	db: Db,
	tickets: TicketManager,
	blocker: string,
	blocked: string,
) {
	db.prepare(
		"INSERT INTO edge (source_id, target_id, kind) VALUES (?, ?, 'blocks')",
	).run(tickets.resolve(blocker), tickets.resolve(blocked));
}

describe("TicketManager.create", () => {
	test("allocates sequential external IDs per project", () => {
		const { tickets } = setup();
		const ids = ["a", "b", "c"].map(
			(title) => tickets.create({ project: "gs", title }).id,
		);
		expect(ids).toEqual(["gs-1", "gs-2", "gs-3"]);
		expect(tickets.create({ project: "ur", title: "x" }).id).toBe("ur-1");
	});

	test("returns external references and defaults", () => {
		const { db, repos, tickets } = setup();
		repos.add("gs", { name: "web" });
		db.prepare(
			"INSERT INTO feature (seq, title, rank) VALUES (7, 'f', 'a0')",
		).run();
		const parent = tickets.create({
			project: "ur",
			title: "epic",
			type: "epic",
		});
		const child = tickets.create({
			project: "gs",
			title: "child",
			parent: parent.id,
			repo: "web",
			feature: "F-7",
			branch: "b",
			priority: 1,
			type: "d",
		});
		expect(child).toMatchObject({
			id: "gs-1",
			project: "gs",
			repo: "web",
			feature: "F-7",
			parent: "ur-1",
			type: "design",
			status: "open",
			priority: 1,
			body: "",
			branch: "b",
			children_total: 0,
			children_closed: 0,
			blocked: false,
		});
		expect(Object.keys(child)).not.toContain("internal_id");
		expect(parent.type).toBe("task");
		expect(parent.priority).toBe(2);
	});

	test("appends rank after the last sibling", () => {
		const { tickets } = setup();
		const ranks = [1, 2, 3].map(
			(n) => tickets.create({ project: "gs", title: `t${n}` }).rank,
		);
		expect([...ranks].sort()).toEqual(ranks);
		expect(new Set(ranks).size).toBe(3);
	});

	test("rejects bad input with the right codes", () => {
		const { db, projects, repos, tickets } = setup();
		repos.add("ur", { name: "core" });
		expect(
			errorCode(() => tickets.create({ project: "nope", title: "x" })),
		).toBe("not_found");
		expect(errorCode(() => tickets.create({ project: "gs", title: " " }))).toBe(
			"invalid_argument",
		);
		expect(
			errorCode(() =>
				tickets.create({ project: "gs", title: "x", type: "bug" }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				tickets.create({ project: "gs", title: "x", priority: 5 }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				tickets.create({ project: "gs", title: "x", parent: "gs-9" }),
			),
		).toBe("invalid_parent");
		expect(
			errorCode(() =>
				tickets.create({ project: "gs", title: "x", repo: "core" }),
			),
		).toBe("invalid_argument");
		expect(
			errorCode(() =>
				tickets.create({ project: "gs", title: "x", feature: "F-1" }),
			),
		).toBe("invalid_argument");
		// Failed creates must not consume seqs.
		expect(tickets.create({ project: "gs", title: "ok" }).id).toBe("gs-1");
		expect(projects.row("gs").next_seq).toBe(2);
		expect(db.prepare("SELECT count(*) AS n FROM ticket").get()).toEqual({
			n: 1,
		});
	});
});

describe("TicketManager.resolve", () => {
	test("resolves live IDs and aliases, else not_found", () => {
		const { db, projects, tickets } = setup();
		const t = tickets.create({ project: "gs", title: "x" });
		const id = tickets.resolve(t.id);
		db.prepare(
			"INSERT INTO ticket_alias (alias, ticket_id) VALUES ('ur-abcde', ?)",
		).run(id);
		expect(tickets.resolve("ur-abcde")).toBe(id);
		projects.rename("gs", "game");
		expect(tickets.resolve("gs-1")).toBe(id);
		expect(tickets.resolve("game-1")).toBe(id);
		expect(tickets.get("gs-1").id).toBe("game-1");
		expect(errorCode(() => tickets.resolve("gs-2"))).toBe("not_found");
		expect(errorCode(() => tickets.resolve("nonsense"))).toBe("not_found");
	});

	test("a live ID wins over an alias with the same text", () => {
		const { db, tickets } = setup();
		const a = tickets.resolve(tickets.create({ project: "gs", title: "a" }).id);
		const b = tickets.resolve(tickets.create({ project: "ur", title: "b" }).id);
		db.prepare(
			"INSERT INTO ticket_alias (alias, ticket_id) VALUES ('gs-1', ?)",
		).run(b);
		expect(tickets.resolve("gs-1")).toBe(a);
	});
});

describe("TicketManager.update", () => {
	test("updates fields and clears nullable ones", () => {
		const { db, repos, tickets } = setup();
		repos.add("gs", { name: "web" });
		db.prepare(
			"INSERT INTO feature (seq, title, rank) VALUES (1, 'f', 'a0')",
		).run();
		const parent = tickets.create({ project: "gs", title: "p" });
		const t = tickets.create({ project: "gs", title: "t" });
		const updated = tickets.update(t.id, {
			title: "T",
			body: "B",
			type: "r",
			status: "in_progress",
			priority: 0,
			branch: "br",
			repo: "web",
			feature: "F-1",
			parent: parent.id,
		});
		expect(updated).toMatchObject({
			title: "T",
			body: "B",
			type: "reminder",
			status: "in_progress",
			priority: 0,
			branch: "br",
			repo: "web",
			feature: "F-1",
			parent: "gs-1",
		});
		const cleared = tickets.update(t.id, {
			branch: null,
			repo: null,
			feature: null,
			parent: null,
		});
		expect(cleared).toMatchObject({
			branch: null,
			repo: null,
			feature: null,
			parent: null,
		});
		expect(cleared.title).toBe("T");
	});

	test("reparenting appends after the new siblings", () => {
		const { tickets } = setup();
		const p = tickets.create({ project: "gs", title: "p" });
		const c1 = tickets.create({ project: "gs", title: "c1", parent: p.id });
		const t = tickets.create({ project: "gs", title: "t" });
		const moved = tickets.update(t.id, { parent: p.id });
		expect(moved.rank > c1.rank).toBe(true);
	});

	test("rejects parent cycles", () => {
		const { tickets } = setup();
		const a = tickets.create({ project: "gs", title: "a" });
		const b = tickets.create({ project: "ur", title: "b", parent: a.id });
		const c = tickets.create({ project: "gs", title: "c", parent: b.id });
		expect(errorCode(() => tickets.update(a.id, { parent: c.id }))).toBe(
			"cycle",
		);
		expect(errorCode(() => tickets.update(a.id, { parent: a.id }))).toBe(
			"cycle",
		);
		expect(errorCode(() => tickets.update(a.id, { parent: "gs-99" }))).toBe(
			"invalid_parent",
		);
		expect(tickets.get(a.id).parent).toBeNull();
	});

	test("closing with open children needs force", () => {
		const { tickets } = setup();
		const p = tickets.create({ project: "gs", title: "p" });
		const c = tickets.create({ project: "gs", title: "c", parent: p.id });
		tickets.update(c.id, { status: "in_review" });
		expect(() => tickets.update(p.id, { status: "closed" })).toThrow(
			"has 1 unclosed children",
		);
		tickets.update(c.id, { status: "in_progress" });
		expect(errorCode(() => tickets.update(p.id, { status: "closed" }))).toBe(
			"conflict",
		);
		expect(tickets.update(p.id, { status: "closed", force: true }).status).toBe(
			"closed",
		);
		tickets.update(p.id, { status: "open" });
		tickets.update(c.id, { status: "closed" });
		expect(tickets.update(p.id, { status: "closed" })).toMatchObject({
			status: "closed",
			children_total: 1,
			children_closed: 1,
		});
	});

	test("repo must belong to the ticket's project", () => {
		const { repos, tickets } = setup();
		repos.add("ur", { name: "core" });
		const t = tickets.create({ project: "gs", title: "t" });
		expect(errorCode(() => tickets.update(t.id, { repo: "core" }))).toBe(
			"invalid_argument",
		);
	});
});

describe("TicketManager.get", () => {
	test("includes meta, edges and activities with external IDs", () => {
		const { db, tickets } = setup();
		const a = tickets.create({ project: "gs", title: "a" });
		const b = tickets.create({ project: "ur", title: "b" });
		const id = tickets.resolve(a.id);
		db.prepare(
			"INSERT INTO meta (ticket_id, key, value) VALUES (?, 'k', 'v')",
		).run(id);
		db.prepare(
			`INSERT INTO activity (ticket_id, timestamp, author, message, meta_json)
			 VALUES (?, '2026-01-01T00:00:00.000Z', 'me', 'hi', '{"x":"y"}')`,
		).run(id);
		block(db, tickets, b.id, a.id);
		const detail = tickets.get(a.id);
		expect(detail.meta).toEqual({ k: "v" });
		expect(detail.edges).toEqual([
			{ kind: "blocks", direction: "incoming", other: "ur-1" },
		]);
		expect(detail.activities).toEqual([
			{
				timestamp: "2026-01-01T00:00:00.000Z",
				author: "me",
				message: "hi",
				meta: { x: "y" },
			},
		]);
		expect(detail.blocked).toBe(true);
		expect(tickets.get(b.id).edges).toEqual([
			{ kind: "blocks", direction: "outgoing", other: "gs-1" },
		]);
	});

	test("a closed blocker ends a blocking chain", () => {
		const { db, tickets } = setup();
		const [b, a, t] = ["b", "a", "t"].map(
			(title) => tickets.create({ project: "gs", title }).id,
		) as [string, string, string];
		block(db, tickets, b, a); // b blocks a
		block(db, tickets, a, t); // a blocks t
		expect(tickets.get(t).blocked).toBe(true);
		tickets.update(a, { status: "closed" });
		expect(tickets.get(a).blocked).toBe(true);
		expect(tickets.get(t).blocked).toBe(false);
	});
});

describe("TicketManager validation", () => {
	test("rejects unknown statuses", () => {
		const { tickets } = setup();
		const t = tickets.create({ project: "gs", title: "t" });
		const bogus = "done" as TicketStatus;
		expect(errorCode(() => tickets.update(t.id, { status: bogus }))).toBe(
			"invalid_argument",
		);
		expect(errorCode(() => tickets.list({ status: [bogus] }))).toBe(
			"invalid_argument",
		);
		expect(tickets.get(t.id).status).toBe("open");
	});

	test("not_found messages never expose internal ids", () => {
		const { tickets } = setup();
		expect(() => tickets.row(424242)).toThrow(UrukError);
		expect(() => tickets.row(424242)).not.toThrow(/424242/);
		expect(() => tickets.ticket(424242)).not.toThrow(/424242/);
	});

	test("a create that fails inside its transaction keeps the seq", () => {
		const { db, tickets } = setup();
		db.exec(
			`CREATE TRIGGER fail_insert BEFORE INSERT ON ticket
			 BEGIN SELECT RAISE(ABORT, 'boom'); END`,
		);
		expect(() => tickets.create({ project: "gs", title: "x" })).toThrow("boom");
		db.exec("DROP TRIGGER fail_insert");
		expect(tickets.create({ project: "gs", title: "y" }).id).toBe("gs-1");
	});
});

describe("TicketManager.list", () => {
	test("filters by projects, statuses, type and top-level", () => {
		const { tickets } = setup();
		const a = tickets.create({ project: "gs", title: "a" });
		tickets.create({ project: "gs", title: "child", parent: a.id });
		tickets.create({ project: "ur", title: "b", type: "design" });
		const closed = tickets.create({ project: "ur", title: "c" });
		tickets.update(closed.id, { status: "closed" });

		const ids = (q: Parameters<TicketManager["list"]>[0]) =>
			tickets.list(q).map((t) => t.id);
		expect(ids({ project: ["gs", "ur"] })).toEqual(["gs-1", "ur-1"]);
		expect(ids({ project: ["gs"] })).toEqual(["gs-1"]);
		expect(ids({})).toEqual(["gs-1", "ur-1"]);
		expect(ids({ all: true })).toEqual(["gs-1", "gs-2", "ur-1", "ur-2"]);
		expect(ids({ status: ["closed"] })).toEqual(["ur-2"]);
		expect(ids({ type: "d" })).toEqual(["ur-1"]);
		expect(ids({ parent: a.id })).toEqual(["gs-2"]);
		expect(errorCode(() => tickets.list({ project: ["nope"] }))).toBe(
			"not_found",
		);
	});

	test("orders by priority then rank and filters by feature", () => {
		const { db, tickets } = setup();
		db.prepare(
			"INSERT INTO feature (seq, title, rank) VALUES (1, 'f', 'a0')",
		).run();
		tickets.create({ project: "gs", title: "a", feature: "F-1" });
		tickets.create({ project: "gs", title: "b", priority: 0 });
		tickets.create({ project: "gs", title: "c", feature: "F-1" });
		expect(tickets.list().map((t) => t.title)).toEqual(["b", "a", "c"]);
		expect(tickets.list({ feature: "F-1" }).map((t) => t.title)).toEqual([
			"a",
			"c",
		]);
		expect(errorCode(() => tickets.list({ feature: "F-9" }))).toBe("not_found");
	});

	test("tree lists the subtree depth-first with depth and rollups", () => {
		const { tickets } = setup();
		const root = tickets.create({ project: "gs", title: "root" });
		const c1 = tickets.create({
			project: "gs",
			title: "c1",
			parent: root.id,
			priority: 4,
		});
		const c2 = tickets.create({
			project: "ur",
			title: "c2",
			parent: root.id,
			priority: 0,
		});
		tickets.create({ project: "gs", title: "g1", parent: c1.id });
		const g2 = tickets.create({ project: "gs", title: "g2", parent: c1.id });
		tickets.update(g2.id, { status: "closed" });
		tickets.create({ project: "gs", title: "other" });

		const tree = tickets.list({ tree: root.id, all: true });
		expect(tree.map((t) => [t.title, t.depth])).toEqual([
			["root", 0],
			["c1", 1],
			["g1", 2],
			["g2", 2],
			["c2", 1],
		]);
		expect(tree[0]).toMatchObject({ children_total: 2, children_closed: 0 });
		expect(tree[1]).toMatchObject({ children_total: 2, children_closed: 1 });
		expect(tickets.list({ tree: root.id }).map((t) => t.title)).toEqual([
			"root",
			"c1",
			"g1",
			"c2",
		]);
		expect(c2.parent).toBe("gs-1");
	});
});

describe("TicketManager.lineage", () => {
	test("is the canonical ID then each ancestor, nearest first", () => {
		const { tickets } = setup();
		const root = tickets.create({ project: "gs", title: "root" });
		const mid = tickets.create({
			project: "gs",
			title: "mid",
			parent: root.id,
		});
		const leaf = tickets.create({
			project: "gs",
			title: "leaf",
			parent: mid.id,
		});
		expect(tickets.lineage(leaf.id)).toEqual(["gs-3", "gs-2", "gs-1"]);
		expect(tickets.lineage(root.id)).toEqual(["gs-1"]);
		expect(errorCode(() => tickets.lineage("gs-9"))).toBe("not_found");
	});
});
