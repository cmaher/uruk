import { describe, expect, test } from "vitest";
import { UrukError } from "./errors.js";
import { normalizeTicketType } from "./model.js";

describe("normalizeTicketType", () => {
	test.each([
		["task", "task"],
		["code", "task"],
		["epic", "task"],
		["t", "task"],
		["design", "design"],
		["d", "design"],
		["reminder", "reminder"],
		["r", "reminder"],
	])("%s -> %s", (input, expected) => {
		expect(normalizeTicketType(input)).toBe(expected);
	});

	test.each(["bug", "", "toString", "Task"])(
		"rejects %j as invalid_argument",
		(input) => {
			const error = (() => {
				try {
					normalizeTicketType(input);
				} catch (caught) {
					return caught;
				}
				throw new Error("expected normalizeTicketType to throw");
			})();
			expect(error).toBeInstanceOf(UrukError);
			expect(error).toMatchObject({ code: "invalid_argument" });
		},
	);
});
