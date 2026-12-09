import { describe, expect, it } from "vitest";
import { suggest } from "./suggest.js";

const inserts = (draft: string, ctx = {}) =>
	suggest(draft, ctx).map((s) => s.insert);

describe("suggest", () => {
	it("offers keys while typing a key, keeping a leading -", () => {
		expect(inserts("st")).toEqual(["status:"]);
		expect(inserts("-p")).toEqual(["-project:", "-prio:", "-parent:"]);
		expect(inserts("")).toEqual([]);
	});

	it("then the key's values, completing the last comma part and skipping given ones", () => {
		expect(inserts("status:")).toEqual([
			"status:open",
			"status:in_progress",
			"status:closed",
			"status:all",
		]);
		expect(inserts("status:open,c")).toEqual(["status:open,closed"]);
		expect(inserts("status:open,")).not.toContain("status:open,open");
		expect(inserts("priority:")).toContain("priority:0");
	});

	it("uses values known from the API", () => {
		expect(inserts("project:g", { project: ["ur", "gs"] })).toEqual([
			"project:gs",
		]);
		expect(inserts("feature:F", { feature: ["F-1"] })).toEqual(["feature:F-1"]);
	});

	it("shows and matches value labels (project names)", () => {
		const ctx = {
			project: ["gs", "ur"],
			labels: { gs: "gstation · gs", ur: "uruk · ur" },
		};
		expect(suggest("project:STA", ctx)).toEqual([
			{ label: "gstation · gs", insert: "project:gs" },
		]);
		expect(suggest("project:u", ctx).map((s) => s.label)).toEqual([
			"uruk · ur",
		]);
	});

	it("offers nothing for free text", () => {
		expect(inserts('"some phrase')).toEqual([]);
	});
});
