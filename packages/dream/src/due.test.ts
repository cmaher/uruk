import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TicketLookup } from "./check.js";
import { dreamDue, dreamStreamsCiting } from "./index.js";
import { gitRun, SAMPLE, tempDir, write } from "./testing.js";

const NOW = new Date("2026-03-10T12:00:00");
const HARVEST = SAMPLE.replace(
	"[discovery]",
	'[harvest]\ntranscripts = ["t/*"]\n\n[discovery]',
);
const lookup: TicketLookup = async (id) =>
	id === "EXAMPLE-1" ? "closed" : id === "EXAMPLE-2" ? "open" : "missing";

function brain(state: string | null, dreamMd = SAMPLE): string {
	const b = tempDir();
	gitRun(b, ["init", "-q"]);
	write(b, "DREAM.md", dreamMd);
	if (state !== null) write(b, ".dream/state.json", state);
	return b;
}

const reasons = async (b: string, newLinks = 0) =>
	(
		await dreamDue(b, {
			ticketLookup: lookup,
			newLinks,
			now: NOW,
			home: "/nowhere",
		})
	).reasons;

describe("due", () => {
	it("is not due right after a dream with nothing new", async () => {
		const b = brain('{"last_run": "2026-03-08"}');
		expect(
			await dreamDue(b, {
				ticketLookup: lookup,
				newLinks: 0,
				now: NOW,
				home: "/nowhere",
			}),
		).toEqual({ due: false, reasons: [], errors: [] });
	});

	it("reports streams whose tickets closed, in active streams only", async () => {
		const b = brain('{"last_run": "2026-03-08"}');
		write(b, "projects/aa/working/s1.md", "EXAMPLE-1 EXAMPLE-2 EXAMPLE-9\n");
		write(
			b,
			"projects/aa/working/s2.md",
			"---\nstatus: done\n---\nEXAMPLE-1\n",
		);
		expect(await reasons(b)).toEqual([
			{
				reason: "closed_refs",
				detail: "projects/aa/working/s1.md: EXAMPLE-1 closed",
			},
		]);
	});

	it("reports days since the last dream against the default or DREAM.md threshold", async () => {
		expect(await reasons(brain(null))).toEqual([
			{ reason: "days_since", detail: "no recorded dream run" },
		]);
		expect(await reasons(brain('{"last_run": "2026-03-03"}'))).toEqual([
			{
				reason: "days_since",
				detail: "7 days since the last dream (2026-03-03; threshold 7)",
			},
		]);
		const lenient = SAMPLE.replace(
			"[discovery]",
			"[thresholds]\ndream_days = 30\n\n[discovery]",
		);
		expect(await reasons(brain('{"last_run": "2026-03-03"}', lenient))).toEqual(
			[],
		);
		await expect(reasons(brain('{"last_run": "soon"}'))).rejects.toThrow(
			"is not a date",
		);
	});

	it("reports unharvested transcripts without writing state", async () => {
		const b = brain('{"last_run": "2026-03-08"}', HARVEST);
		mkdirSync(join(b, "t/a"), { recursive: true });
		const f = join(b, "t/a/s.jsonl");
		writeFileSync(f, "{}\n");
		const t = new Date("2026-03-09T00:00:00").getTime() / 1000;
		utimesSync(f, t, t);
		expect(await reasons(b)).toEqual([
			{ reason: "transcripts", detail: "1 unharvested transcript(s)" },
		]);
		expect(await reasons(b)).toHaveLength(1);
	});

	it("reports new cross-project links", async () => {
		expect(await reasons(brain('{"last_run": "2026-03-08"}'), 2)).toEqual([
			{
				reason: "new_links",
				detail: "2 cross-project link(s) since the last dream run",
			},
		]);
	});
});

describe("streams citing a ticket", () => {
	it("counts active streams' parsed refs of the ticket kind only", () => {
		const b = brain(null);
		write(
			b,
			"working/a.md",
			"---\nrefs:\n  - ticket: NOPE-1\n---\nEXAMPLE-1\n",
		);
		write(b, "working/b.md", "---\nstatus: done\n---\nEXAMPLE-1\n");
		expect(dreamStreamsCiting(b, "EXAMPLE-1")).toEqual(["working/a.md"]);
		// A recorded value no ticket pattern matches is not a ticket ref.
		expect(dreamStreamsCiting(b, "NOPE-1")).toEqual([]);
		// Refs of other kinds (a pr) are not tickets.
		write(b, "working/c.md", "example-org/web#7\n");
		expect(dreamStreamsCiting(b, "web#7")).toEqual([]);
	});
});
