import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	items,
	NEEDS_HUMAN,
	newestReport,
	REPORTS_DIR,
	type Report,
	runSubject,
	section,
} from "./report.js";
import { tempDir } from "./testing.js";

const report = (text: string): Report => ({
	date: "2026-01-15",
	path: `${REPORTS_DIR}/2026-01-15.md`,
	text,
});

describe("report", () => {
	it("section stops at the same level and ignores fenced headings", () => {
		const r = report(
			"# Dream report 2026-01-15\n## Changes\n### C1 a.md: x\n```markdown\n" +
				"## Needs a human\nfake\n```\n## Needs a human\n" +
				"- one\n### sub\n- two\n## Open questions\n- why\n",
		);
		expect(section(r, NEEDS_HUMAN)).toBe("- one\n### sub\n- two");
		expect(section(r, "Open questions")).toBe("- why");
		expect(section(r, "Reviewed")).toBeNull();
		expect(runSubject(r)).toBe("brain:dream: 2026-01-15");
	});

	it("section reads the last run block", () => {
		const r = report(
			"# Dream report 2026-01-15\n## Needs a human\n- old\n" +
				"# Dream report 2026-01-15 (run 2)\n## Changes\n- c\n" +
				"```\n# not a run\n## Needs a human\n- fenced\n```\n" +
				"## Needs a human\n- new\n",
		);
		expect(section(r, NEEDS_HUMAN)).toBe("- new");
		expect(
			section(
				report("# Dream report 2026-01-15\n## Needs a human\n- only\n"),
				NEEDS_HUMAN,
			),
		).toBe("- only");
		expect(section(report("## Needs a human\n- headless\n"), NEEDS_HUMAN)).toBe(
			"- headless",
		);
	});

	it("items split list entries and paragraphs", () => {
		expect(
			items(
				"- first\n  continued\n* second\n1. third\n10) fourth\n\nA paragraph\nwrapped\n\nanother\n",
			),
		).toEqual([
			"first\n  continued",
			"second",
			"third",
			"fourth",
			"A paragraph\nwrapped",
			"another",
		]);
		expect(items("\n\n")).toEqual([]);
	});

	it("newest picks the latest dated file", () => {
		const b = tempDir();
		expect(newestReport(b)).toBeNull();
		const dir = join(b, REPORTS_DIR);
		mkdirSync(dir, { recursive: true });
		expect(newestReport(b)).toBeNull();
		writeFileSync(join(dir, "2026-01-02.md"), "old");
		writeFileSync(join(dir, "2026-02-01.md"), "new");
		writeFileSync(join(dir, "2026-13-01.md"), "bad date");
		writeFileSync(join(dir, "notes.md"), "other");
		const r = newestReport(b);
		expect(r?.path).toBe(".dream/reports/2026-02-01.md");
		expect(r?.text).toBe("new");
	});

	it("an unreadable report is an error naming it", () => {
		const b = tempDir();
		const dir = join(b, REPORTS_DIR);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "2026-01-02.md"), Buffer.from([0xff, 0xfe]));
		expect(() => newestReport(b)).toThrow("2026-01-02.md");
	});
});
