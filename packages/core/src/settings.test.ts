import { expect, test } from "vitest";
import { testManagers } from "./testing.js";

test("settings start unset, round-trip, and null clears", () => {
	const { settings, db } = testManagers();
	expect(settings.get()).toEqual({ theme: null });
	expect(settings.update({ theme: "dracula" })).toEqual({ theme: "dracula" });
	expect(settings.update({ theme: "nord" })).toEqual({ theme: "nord" });
	expect(settings.update({})).toEqual({ theme: "nord" });
	expect(db.prepare("SELECT key, value FROM ui_setting").all()).toEqual([
		{ key: "theme", value: "nord" },
	]);
	expect(settings.update({ theme: null })).toEqual({ theme: null });
	expect(db.prepare("SELECT count(*) AS n FROM ui_setting").get()).toEqual({
		n: 0,
	});
});
