/**
 * Brain sections. A uruk brain holds a top `CLAUDE.md`, `shared/` and one `projects/<key>/` per
 * project; DREAM.md folder paths (`reference`, `working`) are relative to each section. A brain
 * with neither `shared/` nor `projects/` (an ur brain) is one section: the brain root.
 *
 * Only sections present on disk are listed, so a sparse checkout checks what it has.
 */
import { readdirSync, statSync } from "node:fs";
import { join as pathJoin } from "node:path";
import type { Config, Role } from "./config.js";
import { compare, join } from "./files.js";

export const SHARED = "shared";
export const PROJECTS = "projects";

export class Layout {
	private constructor(
		/** Section paths, brain-relative; `[""]` for a single-section brain. */
		readonly sections: string[],
	) {}

	static load(brain: string): Layout {
		const isDir = (rel: string) =>
			statSync(pathJoin(brain, rel), {
				throwIfNoEntry: false,
			})?.isDirectory() ?? false;
		const shared = isDir(SHARED);
		const projects = isDir(PROJECTS);
		if (!shared && !projects) return new Layout([""]);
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
		return new Layout(sections);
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
	 * Whether `rel` lies in a section that is not checked out (a sparse checkout): links into it
	 * cannot be checked here.
	 */
	isAbsent(rel: string): boolean {
		if (this.flat) return false;
		const parts = rel.split("/");
		const section =
			parts[0] === SHARED
				? SHARED
				: parts[0] === PROJECTS && parts.length > 2
					? join(PROJECTS, parts[1] as string)
					: null;
		return section !== null && !this.sections.includes(section);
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
