/**
 * `review` / `reviewed`: durable-doc review scheduling. Each durable doc has its own review
 * interval in `state.json`: a review that finds the doc still accurate doubles it, one that
 * finds drift halves it, clamped to the config's `[min_days, max_days]`.
 */
import { changesSince, type RepoChanges } from "./changes.js";
import type { Config } from "./config.js";
import { DreamError } from "./errors.js";
import * as files from "./files.js";
import { compare } from "./files.js";
import type { Layout } from "./layout.js";
import { daysBetween, initCommits, lastChange, localDate } from "./refs.js";
import type { Outcome, ReviewRecord, State } from "./state.js";

const HISTORY_LIMIT = 20;

export interface ReviewReport {
	/** The docs to review this run: most overdue first, at most `review.per_run`. */
	pick: string[];
	/**
	 * For each picked doc with commits recorded by `reviewed --at`: per repo, what changed since
	 * the most recent recorded commit (narrowed by the doc's `sources` frontmatter).
	 */
	changes_since: Record<string, Record<string, RepoChanges>>;
	docs: DocReview[];
}

export interface DocReview {
	file: string;
	last_reviewed: string | null;
	interval_days: number;
	due: string;
	overdue_days: number;
	reviews: number;
	changed_reviews: number;
	last_verified: string | null;
}

/** What a review found, and the source commits (from `resolveAt`) it was checked against. */
export interface Finding {
	outcome: Outcome;
	note: string | null;
	at: Record<string, string>;
}

/** Durable docs under review: `.md` files in durable folders, except indexes and off-limits. */
function durableDocs(brain: string, cfg: Config, layout: Layout): string[] {
	const folders = layout.folders(cfg, "durable");
	return files
		.walk(brain)
		.filter(
			(f) =>
				f.endsWith(".md") &&
				!f.endsWith("CLAUDE.md") &&
				!layout.isOffLimits(cfg, f) &&
				folders.some((d) => f.startsWith(`${d}/`)),
		);
}

/** `date` plus `days` days, both as `YYYY-MM-DD`. */
function addDays(date: string, days: number): string {
	const d = new Date(Date.parse(date) + days * 86_400_000);
	return d.toISOString().slice(0, 10);
}

export function schedule(
	brain: string,
	cfg: Config,
	layout: Layout,
	state: State,
	now: Date,
): ReviewReport {
	const today = localDate(now);
	const initial = cfg.raw.review.initial_days;
	const init = initCommits(brain);
	const docs: DocReview[] = durableDocs(brain, cfg, layout).map((file) => {
		const text = files.read(brain, file);
		const lv = files.lastVerified(text, files.frontmatter(text));
		const rec = state.reviews[file];
		const last =
			rec && files.isDate(rec.last_reviewed) ? rec.last_reviewed : null;
		const interval = rec?.interval_days ?? initial;
		// Never reviewed: due one interval after its last verification, else after it last
		// changed (git, or mtime when history starts at `brain: init`).
		const anchor = last ?? lv ?? lastChange(brain, file, init, now).date;
		const due =
			anchor === null ? today : addDays(anchor, Math.max(interval, 0));
		return {
			file,
			last_reviewed: last,
			interval_days: interval,
			due,
			overdue_days: daysBetween(due, today),
			reviews: rec?.history.length ?? 0,
			changed_reviews:
				rec?.history.filter((e) => e.outcome === "changed").length ?? 0,
			last_verified: lv,
		};
	});
	docs.sort(
		(a, b) => b.overdue_days - a.overdue_days || compare(a.file, b.file),
	);
	const pick = docs
		.filter((d) => d.overdue_days >= 0)
		.slice(0, cfg.raw.review.per_run)
		.map((d) => d.file);
	const changes: Record<string, Record<string, RepoChanges>> = {};
	for (const file of [...pick].sort(compare)) {
		const rec = state.reviews[file];
		if (!rec) continue;
		const sources = files.frontmatter(files.read(brain, file))?.sources ?? [];
		const c = changesSince(brain, cfg, rec, sources);
		if (Object.keys(c).length > 0) changes[file] = c;
	}
	return { pick, changes_since: changes, docs };
}

/**
 * Record the same review of each of `files` (once per distinct file); all are validated before
 * any is recorded.
 */
export function recordAll(
	brain: string,
	cfg: Config,
	layout: Layout,
	state: State,
	docs: string[],
	finding: Finding,
	now: Date,
): Record<string, ReviewRecord> {
	const durable = new Set(durableDocs(brain, cfg, layout));
	const bad = docs.find((f) => !durable.has(f));
	if (bad !== undefined) {
		throw new DreamError(
			`${bad} is not a durable doc under review (see \`uruk dream review\`)`,
		);
	}
	// A file named twice is one review, not two (which would double its interval twice).
	const out: Record<string, ReviewRecord> = {};
	for (const f of [...new Set(docs)].sort(compare)) {
		out[f] = record(cfg, state, f, finding, localDate(now));
	}
	return out;
}

/** Record a review of `file` (already validated as durable) and adapt its interval. */
function record(
	cfg: Config,
	state: State,
	file: string,
	finding: Finding,
	today: string,
): ReviewRecord {
	const r = cfg.raw.review;
	const prev = state.reviews[file];
	const base = prev?.interval_days ?? r.initial_days;
	const raw =
		finding.outcome === "changed"
			? Math.trunc(base / 2)
			: prev === undefined
				? r.initial_days // The first review only confirms the starting interval.
				: base * 2;
	const interval = Math.min(Math.max(raw, r.min_days), r.max_days);
	const history = [
		...(prev?.history ?? []),
		{
			date: today,
			outcome: finding.outcome,
			note: finding.note,
			at: finding.at,
		},
	].slice(-HISTORY_LIMIT);
	const rec: ReviewRecord = {
		last_reviewed: today,
		interval_days: interval,
		history,
	};
	state.reviews[file] = rec;
	return rec;
}
