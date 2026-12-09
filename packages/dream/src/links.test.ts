import { describe, expect, it } from "vitest";
import { dreamRefLinks } from "./index.js";
import { gitRun, SAMPLE, tempDir, write } from "./testing.js";

function brain(files: Record<string, string>): string {
	const b = tempDir();
	gitRun(b, ["init", "-q"]);
	write(b, "DREAM.md", SAMPLE);
	for (const [rel, text] of Object.entries(files)) write(b, rel, text);
	return b;
}

describe("ref links", () => {
	it("reports a ref cited in two or more sections, not one cited in one", () => {
		const b = brain({
			"shared/reference/a.md": "EXAMPLE-1 and PR #4\n",
			"projects/aa/working/x.md": "about EXAMPLE-1, EXAMPLE-2\n",
			"projects/aa/reference/y.md": "EXAMPLE-2 again\n",
			"projects/bb/reference/z.md": "PR #4 and EXAMPLE-1\n",
			"projects/bb/reference/generated/g.md": "EXAMPLE-2 (off limits)\n",
		});
		expect(dreamRefLinks(b)).toEqual([
			{
				kind: "ref",
				sections: ["projects/bb", "shared"],
				evidence: [
					"pr:example-repo#4",
					"projects/bb/reference/z.md",
					"shared/reference/a.md",
				],
				created_at: null,
			},
			{
				kind: "ref",
				sections: ["projects/aa", "projects/bb", "shared"],
				evidence: [
					"ticket:EXAMPLE-1",
					"projects/aa/working/x.md",
					"projects/bb/reference/z.md",
					"shared/reference/a.md",
				],
				created_at: null,
			},
		]);
	});

	it("a single-section brain has none", () => {
		const b = brain({
			"reference/a.md": "EXAMPLE-1",
			"working/b.md": "EXAMPLE-1",
		});
		expect(dreamRefLinks(b)).toEqual([]);
	});
});
