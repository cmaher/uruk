import { describe, expect, test } from "vitest";
import { ProjectManager } from "../projects.js";
import { RepoManager } from "../repos.js";
import { testDb } from "../testing.js";
import { TicketManager } from "./manager.js";
import { insertAlias } from "./queries.js";

function setup() {
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	for (const key of ["gs", "ur"]) projects.add({ key });
	return { db, tickets };
}

describe("allocateSeq", () => {
	test("create skips a seq whose ID is an alias of another ticket", () => {
		const { db, tickets } = setup();
		const held = tickets.create({ project: "gs", title: "held" });
		insertAlias(db, "ur-1", tickets.resolve(held.id));
		insertAlias(db, "ur-2", tickets.resolve(held.id));
		expect(tickets.create({ project: "ur", title: "new" }).id).toBe("ur-3");
		expect(tickets.get("ur-1").title).toBe("held");
	});

	test("move skips a seq whose ID is an alias of another ticket", () => {
		const { db, tickets } = setup();
		const held = tickets.create({ project: "gs", title: "held" });
		insertAlias(db, "ur-1", tickets.resolve(held.id));
		const mover = tickets.create({ project: "gs", title: "mover" });
		const [moved] = tickets.move(mover.id, "ur").moved;
		expect(moved?.to).toBe("ur-2");
		expect(tickets.get("ur-1").title).toBe("held");
	});
});
