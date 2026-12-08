import { describe, expect, test } from "vitest";
import { testManagers } from "../testing.js";
import { insertAlias } from "./queries.js";

function setup() {
	const m = testManagers();
	for (const key of ["gs", "ur"]) m.projects.add({ key });
	return m;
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
