import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DreamError, dreamCheck, dreamConfig, dreamLint } from "./index.js";
import { tempDir, write } from "./testing.js";

describe("dream API", () => {
	it("refuses a brain that is not a git repository", () => {
		const b = tempDir();
		expect(() => dreamLint(b)).toThrow(DreamError);
		expect(() => dreamLint(b)).toThrow(
			"is not a git repository: run brain:init",
		);
	});

	it("names a missing DREAM.md", () => {
		const b = tempDir();
		mkdirSync(join(b, ".git"));
		expect(() => dreamConfig(b)).toThrow(
			`${join(b, "DREAM.md")} not found: run brain:init`,
		);
	});

	it("check passes the ticket lookup through and records its states", async () => {
		const b = tempDir();
		mkdirSync(join(b, ".git"));
		write(
			b,
			"DREAM.md",
			'```toml\n[[folders]]\npath = "working"\nrole = "scratch"\n\n[[ref_kinds]]\nkind = "ticket"\npatterns = [\'uruk-\\d+\']\n\n[discovery]\nallowed = true\n```\n',
		);
		write(b, "working/s.md", "uruk-1 and uruk-2");
		const report = await dreamCheck(b, {
			ticketLookup: async (id) => (id === "uruk-1" ? "closed" : "open"),
			now: new Date(2026, 0, 2),
		});
		expect(report.summary).toEqual({
			total: 2,
			done: 1,
			not_done: 1,
			unknown: 0,
			cached: 0,
		});
		expect(report.refs["ticket:uruk-1"]?.checked_at).toBe("2026-01-02");
	});
});
