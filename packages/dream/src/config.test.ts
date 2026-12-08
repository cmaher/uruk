import { describe, expect, it } from "vitest";
import { Config, expand, fill, fillEscaped } from "./config.js";
import { Glob } from "./glob.js";
import { compileRust } from "./regex.js";
import { SAMPLE } from "./testing.js";

function parseError(text: string): string {
	try {
		Config.parse(text);
	} catch (e) {
		return (e as Error).message;
	}
	throw new Error("parsed");
}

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
		for (const path of ["../x", "/etc", "a/../..", ""]) {
			const text = `\`\`\`toml\n[[folders]]\npath = ${JSON.stringify(path)}\nrole = "durable"\n\`\`\`\n`;
			expect(parseError(text)).toContain("is outside the brain");
		}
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
		expect(re.regex.flags).toBe("gim");
		expect(() => compileRust("(?x)a")).toThrow("unsupported inline flag");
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
