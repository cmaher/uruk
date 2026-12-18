/**
 * `status`: where the last dream run stopped. Reads the newest report, looks for its run commit
 * (`brain:dream: <date>` on HEAD's history) and lists uncommitted paths. "No reports yet" is
 * `report: null`, not an error; git failures and unreadable reports are errors.
 */
import { compare, git, gitChecked, lines } from "./files.js";
import {
	items,
	NEEDS_HUMAN,
	newestReport,
	type Report,
	runSubject,
	section,
} from "./report.js";

/** Brain-relative prefix of the dream's own files. */
const DREAM_PREFIX = ".dream/";

export interface ReportStatus {
	/** Brain-relative path of the newest report. */
	path: string;
	date: string;
	/** Subject the run commit has (or will have). */
	run_subject: string;
	/**
	 * Hash of the newest commit on HEAD with exactly that subject; `null` while the report has
	 * uncommitted changes (an earlier run that day being committed doesn't count).
	 */
	run_commit: string | null;
	/** Items under `Needs a human` in the report's last run. */
	needs_human: string[];
}

export interface Uncommitted {
	/** Paths under `.dream/` (report, `state.json`). */
	dream: string[];
	/** Every other uncommitted path (brain content). */
	other: string[];
}

export interface StatusReport {
	/** `null` when there are no reports yet. */
	report: ReportStatus | null;
	uncommitted: Uncommitted;
}

export function status(brain: string): StatusReport {
	const unc = uncommitted(brain);
	const r = newestReport(brain);
	return {
		report:
			r === null ? null : reportStatus(brain, r, unc.dream.includes(r.path)),
		uncommitted: unc,
	};
}

function reportStatus(brain: string, r: Report, dirty: boolean): ReportStatus {
	const subject = runSubject(r);
	const needs = section(r, NEEDS_HUMAN);
	return {
		path: r.path,
		date: r.date,
		run_subject: subject,
		run_commit: dirty ? null : commitWithSubject(brain, subject),
		needs_human: needs === null ? [] : items(needs),
	};
}

/** Newest commit reachable from HEAD whose subject is exactly `subject`. */
function commitWithSubject(brain: string, subject: string): string | null {
	if (git(brain, ["rev-parse", "--verify", "--quiet", "HEAD"]) === null)
		return null;
	const log = gitChecked(brain, [
		"log",
		"--fixed-strings",
		`--grep=${subject}`,
		"--format=%H %s",
		"HEAD",
	]);
	for (const l of lines(log)) {
		const i = l.indexOf(" ");
		if (i >= 0 && l.slice(i + 1) === subject) return l.slice(0, i);
	}
	return null;
}

/** Uncommitted paths (staged, unstaged, untracked), split into `.dream/` and the rest. */
function uncommitted(brain: string): Uncommitted {
	const out = gitChecked(brain, [
		"status",
		"--porcelain=v1",
		"-z",
		"--untracked-files=all",
	]);
	const split: Uncommitted = { dream: [], other: [] };
	for (const path of porcelainPaths(out)) {
		(path.startsWith(DREAM_PREFIX) ? split.dream : split.other).push(path);
	}
	split.dream.sort(compare);
	split.other.sort(compare);
	return split;
}

/**
 * Paths from `git status --porcelain=v1 -z`: `XY path\0`, and for a rename or copy the original
 * path follows as its own field (both are reported).
 */
export function porcelainPaths(out: string): string[] {
	const fields = out.split("\0").filter((f) => f !== "");
	const paths: string[] = [];
	for (let i = 0; i < fields.length; i += 1) {
		const entry = fields[i] as string;
		if (entry.length < 3) continue;
		paths.push(entry.slice(3));
		if (entry.startsWith("R") || entry.startsWith("C")) {
			const orig = fields[i + 1];
			if (orig !== undefined) {
				paths.push(orig);
				i += 1;
			}
		}
	}
	return paths;
}
