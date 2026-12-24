import { describe, expect, it } from "vitest";
import {
	formatQuery,
	parseQuery,
	type QueryError,
	type TicketQuery,
	termsOf,
} from "./index.js";

function ok(s: string): TicketQuery {
	const r = parseQuery(s);
	if (!r.ok)
		throw new Error(`expected ok for ${s}: ${JSON.stringify(r.errors)}`);
	return r.query;
}

function errs(s: string): QueryError[] {
	const r = parseQuery(s);
	if (r.ok) throw new Error(`expected errors for ${s}`);
	return r.errors;
}

/** The error's span text, for readable assertions. */
function spanOf(s: string): string[] {
	return errs(s).map((e) => s.slice(e.start, e.end));
}

function first<T>(xs: readonly T[]): T {
	const [x] = xs;
	if (x === undefined) throw new Error("expected an element");
	return x;
}

function filter(s: string) {
	const q = ok(s);
	expect(q.filters).toHaveLength(1);
	return first(q.filters);
}

describe("parseQuery keys", () => {
	it("parses an empty query", () => {
		expect(ok("  ")).toEqual({ filters: [], text: [], sort: null });
	});

	it("project: comma OR, lowercased", () => {
		expect(filter("project:GS,uruk")).toEqual({
			key: "project",
			negated: false,
			values: ["gs", "uruk"],
		});
		expect(spanOf("project:gs,9x")).toEqual(["9x"]);
	});

	it("status incl. all", () => {
		expect(filter("status:open,in_progress,closed,ALL").values).toEqual([
			"open",
			"in_progress",
			"closed",
			"all",
		]);
		expect(spanOf("status:opened")).toEqual(["opened"]);
		expect(spanOf("-status:all")).toEqual(["-status:all"]);
		expect(filter("-status:closed").negated).toBe(true);
	});

	it("type normalises aliases", () => {
		expect(filter("type:epic,d,r,code").values).toEqual([
			"task",
			"design",
			"reminder",
			"task",
		]);
		expect(spanOf("type:bug")).toEqual(["bug"]);
	});

	it("prio / priority with every comparator", () => {
		expect(filter("prio:0,<1,<=2,>3,>=4,=2").values).toEqual([
			{ op: "=", value: 0 },
			{ op: "<", value: 1 },
			{ op: "<=", value: 2 },
			{ op: ">", value: 3 },
			{ op: ">=", value: 4 },
			{ op: "=", value: 2 },
		]);
		expect(filter("priority:1").key).toBe("prio");
		expect(spanOf("prio:=<2")).toEqual(["=<2"]);
		expect(first(errs("prio:!2")).message).toMatch(/bad comparator/);
		expect(spanOf("prio:<5,x")).toEqual(["<5", "x"]);
	});

	it("feature refs and none", () => {
		expect(filter("feature:f-03,none,F-1").values).toEqual([
			"F-3",
			null,
			"F-1",
		]);
		expect(filter("feature:mcraft-F1,MCRAFT-f02,f-f3,a-f1-F4").values).toEqual([
			"mcraft-F1",
			"mcraft-F2",
			"f-F3",
			"a-f1-F4",
		]);
		expect(spanOf("feature:mcraft-F,mcraft-1,-F1,mcraft-R1")).toEqual([
			"mcraft-F",
			"mcraft-1",
			"-F1",
			"mcraft-R1",
		]);
		expect(spanOf("feature:R-1")).toEqual(["R-1"]);
		expect(spanOf("feature:F-1234567890123456789012")).toEqual([
			"F-1234567890123456789012",
		]);
		expect(filter("feature:F-9007199254740991").values).toEqual([
			"F-9007199254740991",
		]);
	});

	it("parent refs and none; under refs only", () => {
		expect(filter("parent:GS-42,aquarium-ald8o,none").values).toEqual([
			"GS-42",
			"aquarium-ald8o",
			null,
		]);
		expect(filter("under:x7").values).toEqual(["x7"]);
		expect(filter("under:uruk-18").values).toEqual(["uruk-18"]);
		expect(spanOf("under:none")).toEqual(["none"]);
	});

	it("repo names, quoted, and none", () => {
		expect(filter('repo:web,"my repo",NONE').values).toEqual([
			"web",
			"my repo",
			null,
		]);
	});

	it("meta key or key=value", () => {
		expect(filter('meta:pr,"note=a b=c"').values).toEqual([
			{ key: "pr", value: null },
			{ key: "note", value: "a b=c" },
		]);
		expect(spanOf("meta:=x")).toEqual(["=x"]);
		expect(spanOf("meta:k=")).toEqual(["k="]);
	});

	it("is: blocked, ready, top", () => {
		expect(filter("is:blocked,ready,top").values).toEqual([
			"blocked",
			"ready",
			"top",
		]);
		expect(filter("-is:blocked").negated).toBe(true);
		expect(spanOf("is:stale")).toEqual(["stale"]);
	});

	it("claimed: yes or no; holder: any name, kept verbatim", () => {
		expect(filter("claimed:YES,no").values).toEqual(["yes", "no"]);
		expect(filter("-claimed:yes").negated).toBe(true);
		expect(spanOf("claimed:maybe")).toEqual(["maybe"]);
		expect(filter("holder:agy,desk-wsl,claude@laptop#3").values).toEqual([
			"agy",
			"desk-wsl",
			"claude@laptop#3",
		]);
		expect(formatQuery(ok("-holder:Agy claimed:no"))).toBe(
			"-holder:Agy claimed:no",
		);
		expect(filter("holder:None,agy").values).toEqual([null, "agy"]);
		expect(formatQuery(ok("holder:NONE"))).toBe("holder:none");
	});

	it("worker: none, quiet or a name, kept verbatim", () => {
		expect(filter("worker:None,quiet,w3,Helper").values).toEqual([
			null,
			"quiet",
			"w3",
			"Helper",
		]);
		expect(filter("-worker:w1").negated).toBe(true);
		expect(formatQuery(ok("worker:NONE -worker:w1"))).toBe(
			"worker:none -worker:w1",
		);
	});

	it("created / updated relative and absolute", () => {
		expect(filter("created:<7d,>12h,>=2026-01-31,<=2026-02-28").values).toEqual(
			[
				{ kind: "relative", op: "<", amount: 7, unit: "d" },
				{ kind: "relative", op: ">", amount: 12, unit: "h" },
				{ kind: "absolute", op: ">=", date: "2026-01-31" },
				{ kind: "absolute", op: "<=", date: "2026-02-28" },
			],
		);
		expect(filter("updated:<14d").key).toBe("updated");
		expect(spanOf("updated:<=7d")).toEqual(["<=7d"]);
		expect(spanOf("updated:>2026-01-01")).toEqual([">2026-01-01"]);
		expect(spanOf("created:>=2026-02-30")).toEqual([">=2026-02-30"]);
		expect(spanOf("created:7d")).toEqual(["7d"]);
		expect(spanOf("created:<7w")).toEqual(["<7w"]);
		expect(spanOf("created:<1234567890123456789012d")).toEqual([
			"<1234567890123456789012d",
		]);
	});

	it("sort with direction", () => {
		expect(ok("sort:-updated").sort).toEqual({ field: "updated", desc: true });
		expect(ok("sort:title").sort).toEqual({ field: "title", desc: false });
		expect(spanOf("sort:id")).toEqual(["sort:id"]);
		expect(spanOf("-sort:rank")).toEqual(["-sort:rank"]);
		expect(spanOf("sort:rank,title")).toEqual(["sort:rank,title"]);
		expect(spanOf("sort:rank sort:title")).toEqual(["sort:title"]);
	});

	it("keeps repeated keys as separate ANDed filters", () => {
		const q = ok("status:open -status:closed prio:<2 prio:>0");
		expect(q.filters.map((f) => [f.key, f.negated])).toEqual([
			["status", false],
			["status", true],
			["prio", false],
			["prio", false],
		]);
	});
});

describe("parseQuery free text", () => {
	it("collects words and phrases", () => {
		expect(ok('fix "login page" -flaky :x').text).toEqual([
			{ value: "fix", phrase: false, negated: false },
			{ value: "login page", phrase: true, negated: false },
			{ value: "flaky", phrase: false, negated: true },
			{ value: ":x", phrase: false, negated: false },
		]);
	});

	it("negates bare words and quoted phrases with a leading -", () => {
		expect(ok('-"login page" -bug foo-bar -x-y -ünï').text).toEqual([
			{ value: "login page", phrase: true, negated: true },
			{ value: "bug", phrase: false, negated: true },
			{ value: "foo-bar", phrase: false, negated: false },
			{ value: "x-y", phrase: false, negated: true },
			{ value: "ünï", phrase: false, negated: true },
		]);
		expect(ok('"-not negated"').text).toEqual([
			{ value: "-not negated", phrase: true, negated: false },
		]);
	});

	it("mixes negated text with key terms", () => {
		const q = ok("status:open -flaky -prio:4 fix");
		expect(q.filters.map((f) => [f.key, f.negated])).toEqual([
			["status", false],
			["prio", true],
		]);
		expect(q.text.map((t) => [t.value, t.negated])).toEqual([
			["flaky", true],
			["fix", false],
		]);
	});

	it("a lone or doubled dash is an error spanning the term", () => {
		expect(errs("a - b")).toEqual([
			{
				message: "- must be followed by a word or phrase to exclude",
				start: 2,
				end: 3,
			},
		]);
		expect(spanOf("a -- b")).toEqual(["--"]);
		expect(spanOf("a --- b")).toEqual(["---"]);
		// A word after a double dash stays positive (`--force`, `--no-verify`).
		expect(ok("--force --no-verify").text).toEqual([
			{ value: "--force", phrase: false, negated: false },
			{ value: "--no-verify", phrase: false, negated: false },
		]);
		expect(spanOf('-"a b')).toEqual(['"a b']);
		expect(spanOf('-""')).toEqual(['-""']);
	});
});

describe("parseQuery error spans", () => {
	it("unknown key spans the key name only", () => {
		const s = "status:open -colour:red";
		expect(errs(s)).toEqual([
			{
				message: expect.stringMatching(/unknown key: colour/),
				start: 13,
				end: 19,
			},
		]);
	});

	it("unterminated quote spans from the quote to the end", () => {
		const s = 'bug "login page';
		expect(errs(s)).toEqual([
			{ message: "unterminated quote", start: 4, end: 15 },
		]);
		expect(spanOf('repo:"a b')).toEqual(['"a b']);
	});

	it("stray and empty quotes", () => {
		expect(spanOf('fo"o"')).toEqual(['fo"o"']);
		expect(spanOf('"" ok')).toEqual(['""']);
		expect(spanOf('" "')).toEqual(['" "']);
	});

	it("empty values span the empty slot", () => {
		expect(errs("type:")).toEqual([
			{ message: "empty value for type", start: 5, end: 5 },
		]);
		expect(errs("x status:open,,closed").map((e) => [e.start, e.end])).toEqual([
			[14, 14],
		]);
		expect(errs("status:open,").map((e) => [e.start, e.end])).toEqual([
			[12, 12],
		]);
	});

	it("reports every error", () => {
		expect(spanOf("foo:1 prio:9 type:bug")).toEqual(["foo", "9", "bug"]);
	});
});

describe("parseQuery input limits", () => {
	it("rejects C0 control characters with the character's span", () => {
		const s = "status:open ab\u0000cd";
		expect(errs(s)).toEqual([
			{ message: "control character U+0000 not allowed", start: 14, end: 15 },
		]);
		expect(spanOf('x "a\u001fb"')).toEqual(["\u001f"]);
		expect(spanOf("meta:k=\u0007")).toEqual(["\u0007"]);
		// Tab, newline and CR stay whitespace separators.
		expect(ok("a\tb\nc\rd").text.map((t) => t.value)).toEqual([
			"a",
			"b",
			"c",
			"d",
		]);
	});

	it("bounds relative date amounts per unit", () => {
		expect(filter("created:<36500d").values).toEqual([
			{ kind: "relative", op: "<", amount: 36500, unit: "d" },
		]);
		expect(filter("updated:>876000h").values).toHaveLength(1);
		expect(spanOf("created:<36501d")).toEqual(["<36501d"]);
		expect(spanOf("updated:>876001h")).toEqual([">876001h"]);
		expect(spanOf("updated:<99999999999999d")).toEqual(["<99999999999999d"]);
	});
});

describe("termsOf", () => {
	it("returns spans, keys and values per term", () => {
		const s = ' -status:open,closed  "a b" word';
		const terms = termsOf(s);
		expect(
			terms.map((t) => [t.start, t.end, t.key, t.negated, t.phrase]),
		).toEqual([
			[1, 20, "status", true, false],
			[22, 27, null, false, true],
			[28, 32, null, false, false],
		]);
		expect(first(terms).values.map((v) => s.slice(v.start, v.end))).toEqual([
			"open",
			"closed",
		]);
		expect(s.slice(first(terms).keyStart, first(terms).keyEnd)).toBe("status");
	});
});

describe("formatQuery", () => {
	it("formats canonically", () => {
		const s =
			'word Priority:=1,<2 type:epic "a phrase" repo:"x y",None meta:"k=v w" feature:f-01 sort:-created';
		expect(formatQuery(ok(s))).toBe(
			'prio:1,<2 type:task repo:"x y",none meta:"k=v w" feature:F-1 word "a phrase" sort:-created',
		);
	});

	it("quotes hand-built words that would not lex back as words", () => {
		const q: TicketQuery = {
			filters: [],
			text: [
				{ value: "a b", phrase: false, negated: false },
				{ value: "status:open", phrase: false, negated: false },
				{ value: "-is:top", phrase: false, negated: false },
				{ value: "-flaky", phrase: false, negated: false },
				{ value: "1:2", phrase: false, negated: false },
				{ value: "flaky", phrase: false, negated: true },
				{ value: "-x", phrase: false, negated: true },
				{ value: "--y", phrase: false, negated: true },
				{ value: "--z", phrase: false, negated: false },
				{ value: "--", phrase: false, negated: false },
			],
			sort: null,
		};
		const s = formatQuery(q);
		expect(s).toBe(
			'"a b" "status:open" "-is:top" "-flaky" 1:2 -flaky -"-x" -"--y" --z "--"',
		);
		expect(ok(s).text.map((t) => [t.value, t.negated])).toEqual(
			q.text.map((t) => [t.value, t.negated]),
		);
		expect(ok(s).filters).toEqual([]);
	});

	it("round-trips a generated corpus", () => {
		let seed = 42;
		const rand = (n: number) => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed % n;
		};
		const pick = <T>(xs: readonly T[]) => xs[rand(xs.length)] as T;
		const values: Record<string, string[]> = {
			project: ["gs", "URUK", "a-1"],
			status: ["open", "in_progress", "closed", "all"],
			type: ["task", "epic", "d", "R"],
			prio: ["0", "<1", "<=2", ">3", ">=4", "=2"],
			priority: ["1", "<4"],
			feature: ["F-1", "f-007", "none"],
			parent: ["gs-1", "UR-250", "none"],
			under: ["gs-2"],
			repo: ["web", '"two words"', "none", '"a,b"'],
			meta: ["k", "k=v", '"k=v w"'],
			is: ["blocked", "ready", "top"],
			claimed: ["yes", "no"],
			holder: ["agy", "desk-wsl", "claude@laptop#3", "none"],
			created: ["<7d", ">2h", ">=2026-01-31", "<=2025-12-01"],
			updated: ["<14d", ">=2026-03-01"],
		};
		const keys = Object.keys(values);
		const texts = [
			"bug",
			'"login page"',
			"-flaky",
			'-"a b"',
			"--force",
			"x,y",
			'"a  b"',
		];
		for (let i = 0; i < 500; i++) {
			const parts: string[] = [];
			const n = 1 + rand(6);
			for (let j = 0; j < n; j++) {
				const r = rand(10);
				if (r < 2) {
					parts.push(pick(texts));
					continue;
				}
				const key = pick(keys);
				const vs = Array.from({ length: 1 + rand(3) }, () =>
					pick(values[key] ?? []),
				);
				const neg = key !== "status" && rand(3) === 0 ? "-" : "";
				parts.push(`${neg}${key}:${vs.join(",")}`);
			}
			if (rand(3) === 0)
				parts.push(
					`sort:${pick(["", "-"])}${pick(["rank", "title", "priority"])}`,
				);
			const s = parts.join(" ".repeat(1 + rand(2)));
			const q = ok(s);
			const canonical = formatQuery(q);
			expect(ok(canonical), s).toEqual(q);
			expect(formatQuery(ok(canonical)), s).toBe(canonical);
		}
	});
});
