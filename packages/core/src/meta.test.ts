import { expect, test } from "vitest";
import { UrukError } from "./errors.js";
import { MetaManager } from "./meta.js";
import { ProjectManager } from "./projects.js";
import { RepoManager } from "./repos.js";
import { testDb } from "./testing.js";
import { TicketManager } from "./tickets/manager.js";

test("set, replace and delete meta keys", () => {
	const db = testDb();
	const projects = new ProjectManager(db);
	const tickets = new TicketManager(
		db,
		projects,
		new RepoManager(db, projects),
	);
	const meta = new MetaManager(db, tickets);
	projects.add({ key: "gs" });
	const { id } = tickets.create({ project: "gs", title: "t" });

	meta.set(id, "pr", "1");
	meta.set(id, "pr", "2");
	meta.set(id, "env", "dev");
	expect(tickets.get(id).meta).toEqual({ env: "dev", pr: "2" });
	meta.delete(id, "env");
	expect(tickets.get(id).meta).toEqual({ pr: "2" });

	const codeOf = (fn: () => void) => {
		try {
			fn();
		} catch (err) {
			return err instanceof UrukError ? err.code : "other";
		}
		return "none";
	};
	expect(codeOf(() => meta.delete(id, "env"))).toBe("not_found");
	expect(codeOf(() => meta.set(id, "", "x"))).toBe("invalid_argument");
	expect(codeOf(() => meta.set("gs-9", "k", "x"))).toBe("not_found");
});
