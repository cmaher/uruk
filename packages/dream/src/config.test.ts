import { describe, expect, it } from "vitest";
import { Config, expand, fill, fillEscaped } from "./config.js";
import { isDate, parseDate } from "./files.js";
import { Glob } from "./glob.js";
import { compileRust, escapeRegex } from "./regex.js";
import { SAMPLE } from "./testing.js";

function parseError(text: string): string {
	try {
		Config.parse(text);
	} catch (e) {
		return (e as Error).message;
	}
	throw new Error("parsed");
}

const folder = (path: string) =>
	`\`\`\`toml\n[[folders]]\npath = ${JSON.stringify(path)}\nrole = "durable"\n\`\`\`\n`;

describe("config", () => {
	it("parses the sample and fills defaults", () => {
		const cfg = Config.parse(SAMPLE);
		expect(cfg.kinds).toHaveLength(2);
		expect(cfg.kinds[1]?.patterns[1]?.set.repo).toBe("example-repo");
		expect(cfg.folders("scratch")).toEqual(["working"]);
		expect(cfg.isOffLimits("reference/generated/a/b.sql")).toBe(true);
		expect(cfg.isOffLimits("reference/x.md")).toBe(false);
		expect(cfg.raw.review.per_run).toBe(1);
		expect(cfg.raw.thresholds.quiet_days).toBe(14);
		expect(cfg.raw.repos).toEqual([]);
		expect(cfg.raw.harvest.max_sessions).toBe(10);
	});

	it("repos default their branch, resolve paths and reject duplicates", () => {
		const cfg = Config.parse(
			'```toml\n[[repos]]\nname = "a"\npath = "../a"\n\n[[repos]]\nname = "b"\npath = "/src/b"\nbranch = "origin/main"\n```\n',
		);
		const a = cfg.repo("a");
		expect(a?.branch).toBe("origin/master");
		expect(expand("/brain", a?.path ?? "")).toBe("/a");
		expect(expand("/brain", cfg.repo("b")?.path ?? "")).toBe("/src/b");
		expect(cfg.repo("c")).toBeUndefined();
		expect(
			parseError(
				'```toml\n[[repos]]\nname = "a"\npath = "x"\n\n[[repos]]\nname = "a"\npath = "y"\n```\n',
			),
		).toContain("repeats");
		for (const bad of ["my.repo", "a=b", "", "a b"]) {
			const text = `\`\`\`toml\n[[repos]]\nname = ${JSON.stringify(bad)}\npath = "x"\n\`\`\`\n`;
			expect(parseError(text)).toContain("must be letters");
		}
		expect(() =>
			Config.parse('```toml\n[[repos]]\nname = "my_repo-2"\npath = "x"\n```\n'),
		).not.toThrow();
	});

	it("rejects a missing block, an unknown field and an unfillable template", () => {
		expect(parseError("# no block")).toContain("no ```toml config block");
		expect(
			parseError(
				'```toml\n[[folders]]\npath = "a"\nrole = "durable"\npromote = "b"\n```\n',
			),
		).toContain("promote");
		expect(
			parseError('```toml\n[[folders]]\npath = "a"\nrole = "durables"\n```\n'),
		).toContain("folders[0].role");
		const unfillable =
			'```toml\n[[ref_kinds]]\nkind = "pr"\nid = "{repo}#{n}"\npatterns = [\'#(?P<n>\\d+)\']\n```\n';
		expect(parseError(unfillable)).toContain("{repo}");
		expect(parseError("```toml\nnot toml =\n```\n")).toContain(
			"config block is not valid",
		);
	});

	it("rejects a check without states and other bad values", () => {
		expect(
			parseError(
				'```toml\n[[ref_kinds]]\nkind = "t"\npatterns = [\'T-\\d+\']\ncheck = ["x"]\n```\n',
			),
		).toContain("needs `done` or `not_done`");
		expect(
			parseError(
				"```toml\n[[ref_kinds]]\nkind = \"t\"\npatterns = ['(']\n```\n",
			),
		).toContain("ref kind t: bad pattern");
		expect(parseError("```toml\n[review]\nmin_days = 0\n```\n")).toContain(
			"review:",
		);
		expect(
			parseError('```toml\n[harvest]\nsince = "2026-13-01"\n```\n'),
		).toContain("harvest.since");
		expect(parseError('```toml\noff_limits = ["a/***"]\n```\n')).toContain(
			"off_limits",
		);
		for (const path of ["../x", "/../x", "a/../.."]) {
			expect(parseError(folder(path))).toContain("is outside the brain");
		}
	});

	it("accepts folder paths with slashes at either end, and the root, as ur does", () => {
		for (const path of ["/reference/", "reference/", ".", "/"]) {
			expect(() => Config.parse(folder(path))).not.toThrow();
		}
		const cfg = Config.parse(folder("/reference/"));
		expect(cfg.folders("durable")).toEqual(["reference"]);
	});

	it("reads one-digit months and days in dates, as chrono's %Y-%m-%d does", () => {
		expect(
			Config.parse('```toml\n[harvest]\nsince = "2026-1-5"\n```\n').raw.harvest
				.since,
		).toBe("2026-1-5");
		expect(isDate("2026-1-5")).toBe(true);
		expect(parseDate("2026-1-5")).toBe("2026-01-05");
		expect(isDate("2026-2-30")).toBe(false);
		expect(isDate("2026-001-05")).toBe(false);
	});

	it("fill substitutes known names only", () => {
		const g = { n: "4.2" };
		expect(fill("pr/{n}", g)).toBe("pr/4.2");
		expect(fill("{repo}/{n}", g)).toBeNull();
		expect(fillEscaped("^{n}\\s+\\d{4}$", g)).toBe("^4\\.2\\s+\\d{4}$");
	});
});

describe("rust regex and glob syntax", () => {
	it("translates named groups and leading flags", () => {
		const re = compileRust("(?mi)^(?P<a>x)\\(?P<b>(?<c>y)");
		expect(re.names).toEqual(["a", "c"]);
		expect(re.regex.flags).toBe("gimu");
		expect(() => compileRust("a(?i)b")).toThrow("only supported at the start");
		expect(() => compileRust("(?x)a")).toThrow("unsupported inline flag");
	});

	it("has Rust's Unicode classes, POSIX classes and escapes", () => {
		const first = (p: string, t: string) =>
			compileRust(p).regex.exec(t)?.[0] ?? null;
		expect(first("T-[[:digit:]]+", "see T-42.")).toBe("T-42");
		expect(first("[[:alpha:]_]+", "été x_y")).toBe("t");
		expect(first(String.raw`\p{L}+`, "1 Ünïcode")).toBe("Ünïcode");
		expect(first(String.raw`\pL+`, "1 Ünïcode")).toBe("Ünïcode");
		expect(first(String.raw`\w+`, "café au lait")).toBe("café");
		expect(first(String.raw`\d+`, "x ٣٤ y")).toBe("٣٤");
		expect(first(String.raw`\bé\w*`, "un été")).toBe("été");
		expect(first(String.raw`a\#b\&c\~d\-e`, "a#b&c~d-e")).toBe("a#b&c~d-e");
		expect(first(String.raw`[\w-]+`, "x-ü!")).toBe("x-ü");
		expect(first("[]a]+", "b]a]")).toBe("]a]");
		const v = "a#b&c~d-e.f";
		expect(first(`^${escapeRegex(v)}$`, v)).toBe(v);
	});

	it("matches globs like glob::Pattern", () => {
		expect(new Glob("a/**/b.md").matches("a/b.md")).toBe(true);
		expect(new Glob("a/**/b.md").matches("a/x/y/b.md")).toBe(true);
		expect(new Glob("*.md").matches("x/y.md")).toBe(true);
		expect(new Glob("a?c").matches("abc")).toBe(true);
		expect(new Glob("[!a]x").matches("bx")).toBe(true);
		expect(new Glob("[!a]x").matches("ax")).toBe(false);
		expect(new Glob("a.b").matches("axb")).toBe(false);
		expect(() => new Glob("a**")).toThrow();
		expect(() => new Glob("[ab")).toThrow();
	});
});
