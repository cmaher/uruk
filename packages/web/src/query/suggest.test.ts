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
			"status:in_review",
			"status:to_verify",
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
		expect(inserts("feature:none,ur", { feature: ["F-1", "ur-F1"] })).toEqual([
			"feature:none,ur-F1",
		]);
	});

	it("shows and matches value labels (project names)", () => {
		const ctx = {
			project: ["gs", "ur"],
			projectLabels: { gs: "gstation · gs", ur: "uruk · ur" },
		};
		expect(suggest("project:STA", ctx)).toEqual([
			{ label: "gstation · gs", insert: "project:gs" },
		]);
		expect(suggest("project:u", ctx).map((s) => s.label)).toEqual([
			"uruk · ur",
		]);
	});

	it("labels and name matching are only for project values", () => {
		const ctx = {
			project: ["gs"],
			feature: ["F-1"],
			projectLabels: { gs: "gstation · gs", open: "zopen", "F-1": "F-1 open" },
		};
		expect(suggest("status:o", ctx)).toEqual([
			{ label: "open", insert: "status:open" },
		]);
		expect(suggest("status:", ctx).map((s) => s.label)).toContain("open");
		expect(inserts("feature:op", ctx)).toEqual([]);
		expect(inserts("type:sign", ctx)).toEqual([]);
	});

	it("offers nothing for free text", () => {
		expect(inserts('"some phrase')).toEqual([]);
	});
});
