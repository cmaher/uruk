import { expect, test } from "vitest";
import { ActivityManager } from "./activities.js";
import { UrukError } from "./errors.js";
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
	const { id } = tickets.create({ project: "gs", title: "t" });
	return { tickets, activities: new ActivityManager(db, tickets), id };
}

test("activity metadata round-trips, oldest first", () => {
	const { tickets, activities, id } = setup();
	const first = activities.add(id, {
		author: "workflow",
		message: "verify failed",
		meta: { log: "/tmp/x.log", exit: "1" },
	});
	activities.add(id, { author: "me", message: "fixed" });
	expect(first.timestamp).toMatch(/Z$/);
	expect(activities.list(id)).toEqual([
		first,
		expect.objectContaining({ author: "me", message: "fixed", meta: {} }),
	]);
	expect(activities.list(id, "workflow")).toEqual([first]);
	expect(tickets.get(id).activities[0]?.meta).toEqual({
		log: "/tmp/x.log",
		exit: "1",
	});
});

test("rejects empty author or message", () => {
	const { activities, id } = setup();
	expect(() => activities.add(id, { author: "", message: "m" })).toThrow(
		UrukError,
	);
	expect(() => activities.add(id, { author: "a", message: "" })).toThrow(
		UrukError,
	);
});

test("rejects non-string meta values", () => {
	const { activities, id } = setup();
	const meta = { count: 3 } as unknown as Record<string, string>;
	expect(() => activities.add(id, { author: "a", message: "m", meta })).toThrow(
		/string values/,
	);
	expect(activities.list(id)).toEqual([]);
});
