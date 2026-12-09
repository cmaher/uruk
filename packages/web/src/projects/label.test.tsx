// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { byProjectName, ProjectOptions, projectLabel } from "./label.js";

afterEach(cleanup);

describe("project labels", () => {
	it("shows the name with the key, or the key once when they match", () => {
		expect(projectLabel({ key: "gs", name: "gstation" })).toBe("gstation · gs");
		expect(projectLabel({ key: "ur", name: "ur" })).toBe("ur");
	});

	it("sorts by name, case-insensitively, then key", () => {
		const sorted = byProjectName([
			{ key: "a", name: "zeta" },
			{ key: "c", name: "Beta" },
			{ key: "b", name: "beta" },
			{ key: "d", name: "Alpha" },
		]);
		expect(sorted.map((p) => p.key)).toEqual(["d", "b", "c", "a"]);
	});

	it("renders options as text with the label as title and the key as value", () => {
		render(
			<select aria-label="p">
				<ProjectOptions
					projects={[
						{ key: "x", name: "<b>bold</b>" },
						{ key: "ab", name: "Able" },
					]}
				/>
			</select>,
		);
		const options = screen.getAllByRole("option") as HTMLOptionElement[];
		expect(options.map((o) => [o.value, o.textContent, o.title])).toEqual([
			["x", "<b>bold</b> · x", "<b>bold</b> · x"],
			["ab", "Able · ab", "Able · ab"],
		]);
		expect(document.querySelector("b")).toBeNull();
	});
});
