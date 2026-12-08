import { describe, expect, test } from "vitest";
import { UrukError } from "./errors.js";
import { GraphManager } from "./graph.js";
import { ProjectManager } from "./projects.js";
import { RepoManager } from "./repos.js";
import { testDb } from "./testing.js";
import { TicketManager } from "./tickets/manager.js";

function setup() {
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	projects.add({ key: "gs" });
	const ids = ["a", "b", "c"].map(
		(title) => tickets.create({ project: "gs", title }).id,
	) as [string, string, string];
	return { tickets, graph: new GraphManager(db, tickets), ids };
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

describe("GraphManager blocks", () => {
	test("addBlock records blocker → blocked and is idempotent", () => {
		const { tickets, graph, ids } = setup();
		const [a, b] = ids;
		graph.addBlock(b, a);
		graph.addBlock(b, a);
		expect(tickets.get(b).edges).toEqual([
			{ kind: "blocks", direction: "incoming", other: a },
		]);
		expect(tickets.get(b).blocked).toBe(true);
		graph.removeBlock(b, a);
		expect(tickets.get(b).edges).toEqual([]);
		expect(code(() => graph.removeBlock(b, a))).toBe("not_found");
	});

	test("rejects self blocks and cycles", () => {
		const { graph, ids } = setup();
		const [a, b, c] = ids;
		expect(code(() => graph.addBlock(a, a))).toBe("cycle");
		graph.addBlock(b, a); // a blocks b
		expect(code(() => graph.addBlock(a, b))).toBe("cycle");
		graph.addBlock(c, b); // b blocks c
		expect(code(() => graph.addBlock(a, c))).toBe("cycle");
		expect(code(() => graph.addBlock(a, "gs-99"))).toBe("not_found");
	});
});

describe("GraphManager links", () => {
	test("a link is stored once and visible from both sides", () => {
		const { tickets, graph, ids } = setup();
		const [a, , c] = ids;
		graph.addLink(c, a);
		graph.addLink(a, c);
		expect(tickets.get(a).edges).toEqual([
			{ kind: "relates_to", direction: "outgoing", other: c },
		]);
		expect(tickets.get(c).edges).toEqual([
			{ kind: "relates_to", direction: "incoming", other: a },
		]);
		graph.removeLink(c, a);
		expect(tickets.get(a).edges).toEqual([]);
		expect(code(() => graph.removeLink(a, c))).toBe("not_found");
		expect(code(() => graph.addLink(a, a))).toBe("invalid_argument");
	});
});
