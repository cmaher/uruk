import { type ChangeEvent, routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { testApp } from "../testing.js";

test("theme round-trips, null clears, and each change is an event", async () => {
	const t = testApp();
	const events: ChangeEvent[] = [];
	t.hub.subscribe((e) => events.push(e));
	expect(await t.ok(routes.getSettings)).toEqual({ theme: null });
	expect(
		await t.ok(routes.updateSettings, {}, { body: { theme: "dracula" } }),
	).toEqual({ theme: "dracula" });
	expect(await t.ok(routes.getSettings)).toEqual({ theme: "dracula" });
	expect(await t.ok(routes.updateSettings, {}, { body: {} })).toEqual({
		theme: "dracula",
	});
	expect(
		await t.ok(routes.updateSettings, {}, { body: { theme: null } }),
	).toEqual({ theme: null });
	expect(events).toEqual([
		{ kind: "settings", ids: ["theme"] },
		{ kind: "settings", ids: ["theme"] },
	]);
});

test("an unknown theme is invalid_argument and changes nothing", async () => {
	const t = testApp();
	const events: ChangeEvent[] = [];
	t.hub.subscribe((e) => events.push(e));
	for (const body of [{ theme: "solarized" }, { theme: "" }, { font: "x" }]) {
		const err = await t.fail(routes.updateSettings, {}, { body });
		expect(err).toMatchObject({ status: 400, code: "invalid_argument" });
	}
	expect(await t.ok(routes.getSettings)).toEqual({ theme: null });
	expect(events).toEqual([]);
});
