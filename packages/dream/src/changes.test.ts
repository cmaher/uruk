import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changesSince, parseAt, resolveAt } from "./changes.js";
import { Config } from "./config.js";
import type { ReviewRecord } from "./state.js";
import { sourceRepo, tempDir } from "./testing.js";

function config(repo: string): Config {
	return Config.parse(
		`\`\`\`toml\n[[repos]]\nname = "src"\npath = '${repo}'\n\n[[repos]]\nname = "gone"\npath = "missing-dir"\n\`\`\`\n`,
	);
}

function record(at: Record<string, string>): ReviewRecord {
	return {
		last_reviewed: "2026-01-01",
		interval_days: 30,
		history: [{ date: "2026-01-01", outcome: "unchanged", note: null, at }],
	};
}

function message(f: () => unknown): string {
	try {
		f();
	} catch (e) {
		return (e as Error).message;
	}
	throw new Error("did not throw");
}

describe("changes", () => {
	it("resolveAt expands shas and rejects unknown repos and bad shas", () => {
		const tmp = tempDir();
		const repo = join(tmp, "src");
		const first = sourceRepo(repo);
		const cfg = config(repo);
		expect(resolveAt(tmp, cfg, [["src", first.slice(0, 8)]])).toEqual({
			src: first,
		});
		expect(message(() => resolveAt(tmp, cfg, [["nope", first]]))).toContain(
			"not a repo",
		);
		expect(message(() => resolveAt(tmp, cfg, [["src", "deadbeef"]]))).toContain(
			"--at src=deadbeef",
		);
		expect(message(() => resolveAt(tmp, cfg, [["gone", first]]))).toContain(
			"not a directory",
		);
		expect(
			message(() =>
				resolveAt(tmp, cfg, [
					["src", first],
					["src", first],
				]),
			),
		).toContain("more than once");
		expect(parseAt("a=b")).toEqual(["a", "b"]);
		expect(() => parseAt("a")).toThrow();
		expect(() => parseAt("=b")).toThrow();
	});

	it("counts commits up to the branch and narrows by sources", () => {
		const tmp = tempDir();
		const repo = join(tmp, "src");
		mkdirSync(repo);
		const first = sourceRepo(repo);
		const cfg = config(repo);
		const rec = record({ src: first, gone: first, removed: first });
		const got = changesSince(tmp, cfg, rec, []);
		expect(got.src).toMatchObject({
			commits: 2,
			paths: ["docs/c.md", "src/b.rs"],
			branch: "origin/master",
		});
		expect(got.src?.error).toBeUndefined();
		for (const name of ["gone", "removed"]) {
			expect(got[name]).toMatchObject({ commits: null, paths: null });
			expect(got[name]?.error).toBeTruthy();
		}
		const narrowed = changesSince(tmp, cfg, rec, [["src", "src"]]);
		expect(narrowed.src).toMatchObject({ commits: 1, sources: ["src"] });
		// A source at neither end is an error, not "nothing changed".
		const typo = changesSince(tmp, cfg, rec, [["src", "srcc"]]);
		expect(typo.src).toMatchObject({ commits: null, paths: null });
		expect(typo.src?.error).toContain("srcc");
		expect(changesSince(tmp, cfg, rec, [["src", "src/"]]).src?.commits).toBe(1);
		const bad = changesSince(tmp, cfg, record({ src: "0000000" }), []);
		expect(bad.src?.error).toContain("failed");
	});
});
