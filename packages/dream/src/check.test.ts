import { describe, expect, it } from "vitest";
import {
	attribution,
	type Checked,
	checkAll,
	runOne,
	type Source,
	type StreamRef,
	summarize,
	type TicketLookup,
} from "./check.js";
import { Config } from "./config.js";
import { parseRef, type Ref, type RefsReport, type Stream } from "./refs.js";
import { emptyState } from "./state.js";

/** A config whose checks are `sh -c` scripts, so tests need no fake binaries. */
const CFG = Config.parse(`\`\`\`toml
[[ref_kinds]]
kind = "t"
id = "{key}"
patterns = ['(?P<key>T-\\d+)']
check = ["sh", "-c", "case {key} in T-1) echo 'T-1  Bug  Done';; T-2) echo 'T-2  Bug  In Progress';; T-3) exit 3;; T-5) kill -9 $$;; *) echo 'T-9  Bug  Weird';; esac"]
state = '^{key}\\s+\\S+\\s+(.+)$'
done = ["Done"]
not_done = ["In Progress"]

[[ref_kinds]]
kind = "plain"
patterns = ['P-\\d+']
check = ["sh", "-c", "echo MERGED"]
done = ["MERGED"]

[[ref_kinds]]
kind = "nocheck"
patterns = ['N-\\d+']

[[ref_kinds]]
kind = "missing"
patterns = ['M-\\d+']
check = ["ur-dream-test-no-such-binary"]
done = ["x"]

[[ref_kinds]]
kind = "ticket"
id = "{key}"
patterns = ['(?P<key>uruk-\\d+)']
check = ["sh", "-c", "exit 9"]
done = ["closed"]

[[ref_kinds]]
kind = "slow"
patterns = ['S-\\d+']
check = ["sh", "-c", "sleep 5; echo x"]
done = ["x"]
\`\`\``);

const one = (kind: string, v: string, lookup?: TicketLookup) =>
	runOne(CFG, parseRef(CFG, kind, v), lookup ? { ticketLookup: lookup } : {});

function stream(
	status: string | null,
	recorded: Ref[],
	discovered: Ref[],
): Stream {
	return {
		entry: null,
		frontmatter: status !== null,
		status,
		recorded_refs: recorded,
		discovered_refs: discovered,
		ignored_refs: [],
		unclassified: [],
		last_change: null,
		last_change_source: "empty",
		quiet_days: null,
	};
}

const checked = (
	state: string,
	done: boolean | null,
	cached: boolean,
): Checked => ({
	state,
	done,
	checked_at: "2026-01-01",
	cached,
});
const sr = (s: string, source: Source): StreamRef => ({ stream: s, source });

describe("check", () => {
	it("classifies done, not done and unknown", async () => {
		expect(await one("t", "T-1")).toEqual(["Done", true]);
		expect(await one("t", "T-2")).toEqual(["In Progress", false]);
		expect(await one("t", "T-3")).toEqual(["exit-3", null]);
		// Output for a different id doesn't match the {key}-anchored state regex.
		expect(await one("t", "T-4")).toEqual(["unrecognized", null]);
		expect(await one("t", "T-5")).toEqual(["killed", null]);
		expect(await one("plain", "P-1")).toEqual(["MERGED", true]);
		expect(await one("nocheck", "N-1")).toEqual(["uncheckable", null]);
		expect(await one("missing", "M-1")).toEqual(["missing-command", null]);
		expect(await one("other", "x")).toEqual(["unknown-kind", null]);
	});

	it("resolves ticket refs through the injected lookup instead of the check command", async () => {
		const seen: string[] = [];
		const lookup: TicketLookup = async (id) => {
			seen.push(id);
			return id === "uruk-1" ? "closed" : id === "uruk-2" ? "open" : "missing";
		};
		expect(await one("ticket", "uruk-1", lookup)).toEqual(["closed", true]);
		expect(await one("ticket", "uruk-2", lookup)).toEqual(["open", false]);
		// A missing ticket (a typo?) is unknown, so it is checked again next run.
		expect(await one("ticket", "uruk-3", lookup)).toEqual(["missing", null]);
		expect(await one("ticket", "nope", lookup)).toEqual(["unparsed", null]);
		expect(seen).toEqual(["uruk-1", "uruk-2", "uruk-3"]);
		// Other kinds still run their commands; without a lookup the command runs.
		expect(await one("plain", "P-1", lookup)).toEqual(["MERGED", true]);
		expect(await one("ticket", "uruk-1")).toEqual(["exit-9", null]);
		const failing: TicketLookup = async () => {
			throw new Error("server down");
		};
		await expect(one("ticket", "uruk-1", failing)).rejects.toThrow(
			"server down",
		);
	});

	it("times out a command whose child keeps stdout open", async () => {
		const start = Date.now();
		const r = await runOne(CFG, parseRef(CFG, "slow", "S-1"), {
			timeoutMs: 200,
		});
		expect(r).toEqual(["timeout", null]);
		expect(Date.now() - start).toBeLessThan(2000);
	});

	it("does not re-run refs cached as done", async () => {
		const refs = [parseRef(CFG, "t", "T-2"), parseRef(CFG, "t", "T-1")];
		const state = emptyState();
		state.refs["t:T-2"] = {
			state: "Done",
			done: true,
			checked_at: "2026-01-01",
		};
		const got = await checkAll(CFG, refs, state, "2026-02-02");
		expect(got.get("t:T-2")?.cached).toBe(true);
		expect(got.get("t:T-2")?.checked_at).toBe("2026-01-01");
		expect(got.get("t:T-1")).toEqual({
			state: "Done",
			done: true,
			checked_at: "2026-02-02",
			cached: false,
		});
	});

	it("attribution lists active streams with their source", () => {
		const t1 = () => parseRef(CFG, "t", "T-1");
		const t2 = () => parseRef(CFG, "t", "T-2");
		const report: RefsReport = {
			streams: {
				"working/c": stream("done", [t2()], []),
				"working/b": stream("active", [], [t1()]),
				"working/a": stream(null, [t1()], [t2()]),
			},
			active_refs: [t1(), t2()],
		};
		const got = attribution(report);
		expect(got.get("t:T-1")).toEqual([
			sr("working/a", "recorded"),
			sr("working/b", "discovered"),
		]);
		// The done stream's recorded T-2 is not attributed: only active streams are checked.
		expect(got.get("t:T-2")).toEqual([sr("working/a", "discovered")]);
	});

	it("summarize counts and lists unknown refs", () => {
		const results = new Map<string, Checked>([
			["t:T-1", checked("Done", true, true)],
			["t:T-2", checked("In Progress", false, false)],
			["t:T-3", checked("exit-3", null, false)],
			["plain:P-1", checked("MERGED", true, false)],
		]);
		const streams = new Map([["t:T-3", [sr("working/a", "recorded")]]]);
		const report = summarize(results, streams);
		expect(report.summary).toEqual({
			total: 4,
			done: 2,
			not_done: 1,
			unknown: 1,
			cached: 1,
		});
		expect(report.unknown).toEqual([
			{ ref: "t:T-3", state: "exit-3", streams: [sr("working/a", "recorded")] },
		]);
		expect(report.refs["t:T-1"]?.streams).toEqual([]);
		expect(Object.keys(report.refs)).toEqual([
			"plain:P-1",
			"t:T-1",
			"t:T-2",
			"t:T-3",
		]);
		const json = JSON.parse(JSON.stringify(report));
		expect(json.refs["t:T-3"].state).toBe("exit-3");
		expect(json.refs["t:T-3"].streams[0].source).toBe("recorded");
	});
});
