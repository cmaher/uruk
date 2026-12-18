import { expect, test } from "vitest";
import { errorCode, testManagers } from "./testing.js";

test("set, replace and delete meta keys", () => {
	const { projects, tickets, meta } = testManagers();
	projects.add({ key: "gs" });
	const { id } = tickets.create({ project: "gs", title: "t" });

	meta.set(id, "pr", "1");
	meta.set(id, "pr", "2");
	meta.set(id, "env", "dev");
	expect(tickets.get(id).meta).toEqual({ env: "dev", pr: "2" });
	meta.delete(id, "env");
	expect(tickets.get(id).meta).toEqual({ pr: "2" });
	expect(errorCode(() => meta.delete(id, "env"))).toBe("not_found");
	expect(errorCode(() => meta.set(id, "", "x"))).toBe("invalid_argument");
	expect(errorCode(() => meta.set("gs-9", "k", "x"))).toBe("not_found");
});
