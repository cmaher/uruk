/**
 * Brain sections. A uruk brain holds a top `CLAUDE.md`, `shared/` and one `projects/<key>/` per
 * project; DREAM.md folder paths (`reference`, `working`) are relative to each section. A brain
 * with neither `shared/` nor `projects/` (an ur brain) is one section: the brain root.
 *
 * Only sections present on disk are listed, so a sparse checkout checks what it has. Paths
 * outside a sparse checkout's set are absent: links into them cannot be judged here.
 */
import { readdirSync, statSync } from "node:fs";
import { join as pathJoin } from "node:path";
import type { Config, Role } from "./config.js";
import { compare, git, join, lines } from "./files.js";

export const SHARED = "shared";
export const PROJECTS = "projects";

export class Layout {
	private constructor(
		/** Section paths, brain-relative; `[""]` for a single-section brain. */
		readonly sections: string[],
		private readonly sparse: Sparse | null,
	) {}

	static load(brain: string): Layout {
		const isDir = (rel: string) =>
			statSync(pathJoin(brain, rel), {
				throwIfNoEntry: false,
			})?.isDirectory() ?? false;
		const shared = isDir(SHARED);
		const projects = isDir(PROJECTS);
		const sparse = loadSparse(brain);
		if (!shared && !projects) return new Layout([""], sparse);
		const sections = shared ? [SHARED] : [];
		if (projects) {
			const keys = readdirSync(pathJoin(brain, PROJECTS), {
				withFileTypes: true,
			})
				.filter((e) => e.isDirectory() && !e.name.startsWith("."))
				.map((e) => join(PROJECTS, e.name))
				.sort(compare);
			sections.push(...keys);
		}
		return new Layout(sections, sparse);
	}

	/** Whether the brain is the single root section (ur's layout). */
	get flat(): boolean {
		return this.sections.length === 1 && this.sections[0] === "";
	}

	/** The section `rel` is in, or `null` (a root file or a non-section directory). */
	sectionOf(rel: string): string | null {
		if (this.flat) return "";
		return this.sections.find((s) => rel.startsWith(`${s}/`)) ?? null;
	}

	/**
	 * Whether `rel` (a file or a directory) is outside a sparse checkout's set: not checked out
	 * here, so links into it cannot be judged. In a full checkout nothing is absent.
	 */
	isAbsent(rel: string): boolean {
		const sp = this.sparse;
		if (sp === null) return false;
		const inside = sp.dirs.some(
			(d) => rel === d || rel.startsWith(`${d}/`) || d.startsWith(`${rel}/`),
		);
		if (inside) return false;
		// Cone mode always checks out top-level files; a top-level directory must be listed.
		return rel.includes("/") || sp.topDirs.has(rel);
	}

	/** `rel` relative to its section (unchanged outside any section). */
	local(rel: string): string {
		const s = this.sectionOf(rel);
		return s ? rel.slice(s.length + 1) : rel;
	}

	/** Every section's folders with `role`, brain-relative. */
	folders(cfg: Config, role: Role): string[] {
		return this.sections.flatMap((s) =>
			cfg.folders(role).map((f) => join(s, f)),
		);
	}

	/** Off limits by its brain-relative or its section-relative path. */
	isOffLimits(cfg: Config, rel: string): boolean {
		return cfg.isOffLimits(rel) || cfg.isOffLimits(this.local(rel));
	}
}

interface Sparse {
	/** `git sparse-checkout list`: the directories checked out. */
	dirs: string[];
	/** Top-level directories at HEAD. */
	topDirs: Set<string>;
}

/** The sparse-checkout set, or `null` for a full checkout (or no git). */
function loadSparse(brain: string): Sparse | null {
	if (git(brain, ["config", "--bool", "core.sparseCheckout"]) !== "true") {
		return null;
	}
	const list = git(brain, ["sparse-checkout", "list"]) ?? "";
	const dirs = lines(list)
		.map((l) => l.replace(/^\/+|\/+$/g, ""))
		.filter((l) => l !== "");
	const top = git(brain, ["ls-tree", "-d", "--name-only", "HEAD"]) ?? "";
	return { dirs, topDirs: new Set(lines(top)) };
}
