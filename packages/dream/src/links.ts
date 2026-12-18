/**
 * `links`, the part only DREAM.md can answer: the same ref (ticket, PR, repo, path: whatever
 * DREAM.md's ref kinds match) cited in two or more brain sections. The server adds markdown
 * links, ticket edges and duplicate titles (`uruk dream links` merges them).
 */
import type { Config } from "./config.js";
import * as files from "./files.js";
import { compare } from "./files.js";
import type { Layout } from "./layout.js";
import { matchRefs, refKey } from "./refs.js";

export interface RefLink {
	kind: "ref";
	/** The sections citing the ref, sorted. */
	sections: string[];
	/** The ref (`kind:id`), then every file citing it. */
	evidence: string[];
	created_at: null;
}

/** Refs cited in markdown files of two or more sections; none in a single-section brain. */
export function refLinks(
	brain: string,
	cfg: Config,
	layout: Layout,
): RefLink[] {
	if (layout.flat) return [];
	const cited = new Map<string, Map<string, Set<string>>>();
	for (const rel of files.walk(brain)) {
		const section = layout.sectionOf(rel);
		if (!section || !rel.endsWith(".md") || layout.isOffLimits(cfg, rel)) {
			continue;
		}
		const { refs } = matchRefs(cfg, files.read(brain, rel));
		for (const ref of refs) {
			const key = refKey(ref);
			const bySection = cited.get(key) ?? new Map<string, Set<string>>();
			const paths = bySection.get(section) ?? new Set<string>();
			paths.add(rel);
			bySection.set(section, paths);
			cited.set(key, bySection);
		}
	}
	const out: RefLink[] = [];
	for (const [key, bySection] of [...cited].sort(([a], [b]) => compare(a, b))) {
		if (bySection.size < 2) continue;
		out.push({
			kind: "ref",
			sections: [...bySection.keys()].sort(compare),
			evidence: [
				key,
				...[...bySection.values()].flatMap((p) => [...p]).sort(compare),
			],
			created_at: null,
		});
	}
	return out;
}
