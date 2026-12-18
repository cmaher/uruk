import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { frontmatter, lastVerified, links, normalize, walk } from "./files.js";
import { tempDir } from "./testing.js";

describe("files", () => {
	it("links resolve relative, mount and import targets", () => {
		const text =
			"see [a](../x/a.md#h) and [b](/brain/y/b.md)\n@z.md\n@someone said hi\n" +
			"[web](https://e.example) [up](../../out.md) [abs](/etc/p)";
		const got = links("dir/f.md", text).map((l) => [l.line, l.target]);
		expect(got).toEqual([
			[1, "x/a.md"],
			[1, "y/b.md"],
			[4, null],
			[2, "dir/z.md"],
		]);
	});

	it("normalize refuses paths above the root", () => {
		expect(normalize("a/./b/../c")).toBe("a/c");
		expect(normalize("a/..")).toBe("");
		expect(normalize("../a")).toBeNull();
		expect(normalize("/a")).toBeNull();
	});

	it("walk does not follow symlinked dirs", () => {
		const b = tempDir();
		mkdirSync(join(b, "a"));
		writeFileSync(join(b, "a/x.md"), "x");
		symlinkSync(b, join(b, "a/loop"));
		mkdirSync(join(b, ".git"));
		writeFileSync(join(b, ".git/HEAD"), "x");
		expect(walk(b)).toEqual(["a/loop", "a/x.md"]);
	});

	it("frontmatter reads ignore_refs separately", () => {
		const text =
			"---\nrefs:\n  - ticket: EXAMPLE-1\nignore_refs:\n  - ticket: EXAMPLE-2\nstatus: active\n---\n";
		const fm = frontmatter(text);
		expect(fm?.refs).toEqual([["ticket", "EXAMPLE-1"]]);
		expect(fm?.ignore_refs).toEqual([["ticket", "EXAMPLE-2"]]);
		expect(fm?.fields.get("status")).toBe("active");
	});

	it("frontmatter reads scalars and refs", () => {
		const text =
			"---\nstatus: active  # note\nrefs:\n  - ticket: EXAMPLE-1\n  - pr: 'o/r#2'\n" +
			"last-verified: 2026-01-15\n---\nbody\n";
		const fm = frontmatter(text);
		expect(fm?.fields.get("status")).toBe("active");
		expect(fm?.refs).toEqual([
			["ticket", "EXAMPLE-1"],
			["pr", "o/r#2"],
		]);
		expect(lastVerified(text, fm)).toBe("2026-01-15");
		expect(fm?.ignore_refs).toEqual([]);
		expect(frontmatter("no frontmatter")).toBeNull();
		expect(lastVerified("x\nLast verified: 2025-02-03\n", null)).toBe(
			"2025-02-03",
		);
		expect(lastVerified("Last verified: 2025-02-30\n", null)).toBeNull();
	});

	it("frontmatter keys and ref kinds may be Unicode; dates may have one-digit parts", () => {
		const text =
			"---\nstätus: ok\nrefs:\n  - tïcket: T-1\nlast-verified: 2026-1-5\n---\n";
		const fm = frontmatter(text);
		expect(fm?.fields.get("stätus")).toBe("ok");
		expect(fm?.refs).toEqual([["tïcket", "T-1"]]);
		expect(lastVerified(text, fm)).toBe("2026-01-05");
	});
});
