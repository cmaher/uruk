import { describe, expect, it } from "vitest";
import { Config } from "./config.js";
import { Layout } from "./layout.js";
import {
	daysBetween,
	matchRefs,
	parseRef,
	type Ref,
	refKey,
	scan,
} from "./refs.js";
import { SAMPLE, tempDir, write } from "./testing.js";

const keys = (v: Ref[]) => v.map(refKey);
const NOW = new Date(2026, 1, 1, 12);

describe("refs", () => {
	it("matchRefs canonicalizes and prefers earlier patterns", () => {
		const cfg = Config.parse(SAMPLE);
		const { refs, unclassified } = matchRefs(
			cfg,
			"EXAMPLE-7 and example-org/api#12, PR #3, ISO-9001, OTHER-4",
		);
		expect(keys(refs)).toEqual([
			"ticket:EXAMPLE-7",
			"pr:api#12",
			"pr:example-repo#3",
		]);
		expect([...unclassified]).toEqual(["OTHER-4"]);
	});

	it("scan skips ignored refs in discovery and active refs", () => {
		const cfg = Config.parse(SAMPLE);
		const b = tempDir();
		write(
			b,
			"working/s/README.md",
			"---\nstatus: active\nrefs:\n  - ticket: EXAMPLE-1\nignore_refs:\n  - ticket: EXAMPLE-2\n" +
				"  - pr: api#12\n---\nEXAMPLE-1 EXAMPLE-2 EXAMPLE-3\n",
		);
		write(
			b,
			"working/s/notes.md",
			"// TODO - EXAMPLE-2, see example-org/api#12\n",
		);
		const report = scan(b, cfg, Layout.load(b), NOW);
		const s = report.streams["working/s"];
		expect(keys(s?.discovered_refs ?? [])).toEqual(["ticket:EXAMPLE-3"]);
		expect(keys(s?.ignored_refs ?? [])).toEqual([
			"ticket:EXAMPLE-2",
			"pr:api#12",
		]);
		expect(keys(report.active_refs)).toEqual([
			"ticket:EXAMPLE-1",
			"ticket:EXAMPLE-3",
		]);
		// Not a git repository: the change date comes from file times.
		expect(s?.last_change_source).toBe("mtime");
	});

	it("parseRef reads recorded values", () => {
		const cfg = Config.parse(SAMPLE);
		const r = parseRef(cfg, "pr", "example-org/web#45");
		expect([r.id, r.groups.repo]).toEqual(["web#45", "web"]);
		expect(parseRef(cfg, "pr", "nope").problem).toBe("matches no pattern");
		expect(parseRef(cfg, "branch", "x").problem).toBe("unknown kind");
	});

	it("streams come from every section's scratch folders", () => {
		const cfg = Config.parse(SAMPLE);
		const b = tempDir();
		write(b, "shared/working/a.md", "---\nstatus: done\n---\nEXAMPLE-1");
		write(b, "shared/working/CLAUDE.md", "index");
		write(b, "projects/hyp/working/b/README.md", "EXAMPLE-2");
		write(b, "projects/hyp/working/.hidden.md", "EXAMPLE-3");
		write(b, "projects/hyp/reference/c.md", "EXAMPLE-4");
		const report = scan(b, cfg, Layout.load(b), NOW);
		expect(Object.keys(report.streams)).toEqual([
			"projects/hyp/working/b",
			"shared/working/a.md",
		]);
		expect(keys(report.active_refs)).toEqual(["ticket:EXAMPLE-2"]);
	});

	it("daysBetween counts calendar days", () => {
		expect(daysBetween("2026-01-30", "2026-02-02")).toBe(3);
	});
});
