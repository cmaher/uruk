/**
 * `@uruk/dream`: the mechanical half of the brain:dream skill, ported from `ur dream`. One
 * function per subcommand, each returning the JSON-able result `ur dream <sub>` printed. Every
 * function takes the brain directory; the caller resolves which brain.
 *
 * Only `check`, `harvest` and `reviewed` write, and only `<brain>/.dream/state.json`.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type CandidatesReport, classify } from "./candidates.js";
import { parseAt, resolveAt } from "./changes.js";
import {
	argv,
	attribution,
	type CheckOptions,
	type CheckReport,
	checkAll,
	record,
	runOne,
	summarize,
} from "./check.js";
import { Config, type RawConfig } from "./config.js";
import { type DueInputs, type DueReport, due, ticketStreams } from "./due.js";
import { DreamError } from "./errors.js";
import {
	defaultAsOf,
	type HarvestReport,
	harvest,
	recordHarvest,
} from "./harvest.js";
import { Layout } from "./layout.js";
import { type RefLink, refLinks } from "./links.js";
import { type LintReport, lint } from "./lint.js";
import {
	localDate,
	parseRef,
	type Ref,
	type RefsReport,
	scan,
} from "./refs.js";
import { type ReviewReport, recordAll, schedule } from "./review.js";
import {
	loadState,
	type Outcome,
	reviewRecordJson,
	saveState,
} from "./state.js";
import { type StatusReport, status } from "./status.js";

export type { CandidatesReport } from "./candidates.js";
export type {
	CheckOptions,
	CheckReport,
	TicketLookup,
	TicketStatus,
} from "./check.js";
export { TICKET_STATUSES } from "./check.js";
export { type RawConfig, ROLES, type Role } from "./config.js";
export {
	DEFAULT_DREAM_DAYS,
	DUE_REASONS,
	type DueReason,
	type DueReport,
	type Reason,
} from "./due.js";
export { DreamError } from "./errors.js";
export { GIT_LOCAL_ENV_VARS, gitEnv } from "./git-env.js";
export type { HarvestReport } from "./harvest.js";
export type { RefLink } from "./links.js";
export type { LintReport } from "./lint.js";
export type { Ref, RefsReport, Stream } from "./refs.js";
export type { ReviewReport } from "./review.js";
export { OUTCOMES, type Outcome } from "./state.js";
export type { StatusReport } from "./status.js";

/** Options shared by commands that read the clock. */
export interface ClockOptions {
	/** "Now" for dates and quiet days (default: the current time). */
	now?: Date;
}

export interface TryResult {
	ref: Ref;
	argv: string[] | null;
	state: string;
	done: boolean | null;
}

/** The brain as an absolute path; it must be a git repository. */
function existingBrain(brain: string): string {
	const dir = resolve(brain);
	if (!existsSync(join(dir, ".git"))) {
		throw new DreamError(`${dir} is not a git repository: run brain:init`);
	}
	return dir;
}

/** An opened brain: its directory, validated config and (loaded on first use) its layout. */
interface OpenBrain {
	dir: string;
	cfg: Config;
	readonly layout: Layout;
}

/** `existingBrain` plus `Config.load`; the layout is read only if a command asks for it. */
function open(brain: string): OpenBrain {
	const dir = existingBrain(brain);
	const cfg = Config.load(dir);
	let layout: Layout | undefined;
	return {
		dir,
		cfg,
		get layout() {
			layout ??= Layout.load(dir);
			return layout;
		},
	};
}

/** `config`: the validated DREAM.md config block, defaults filled. */
export function dreamConfig(brain: string): RawConfig {
	return open(brain).cfg.raw;
}

/** `lint`: broken links, index gaps, orphans, long entries, empty and unlisted folders. */
export function dreamLint(brain: string): LintReport {
	const b = open(brain);
	return lint(b.dir, b.cfg, b.layout);
}

/** `refs`: scratch streams with their status, refs and last change. */
export function dreamRefs(brain: string, opts: ClockOptions = {}): RefsReport {
	const b = open(brain);
	return scan(b.dir, b.cfg, b.layout, opts.now ?? new Date());
}

/**
 * `check`: run checks for active streams' refs (refs cached as done are skipped) and record the
 * results in `<brain>/.dream/state.json`.
 */
export async function dreamCheck(
	brain: string,
	opts: CheckOptions & ClockOptions = {},
): Promise<CheckReport> {
	const { dir, cfg, layout } = open(brain);
	const st = loadState(dir);
	const now = opts.now ?? new Date();
	const today = localDate(now);
	const scanned = scan(dir, cfg, layout, now);
	const results = await checkAll(cfg, scanned.active_refs, st, today, opts);
	record(st, results, today);
	saveState(dir, st);
	return summarize(results, attribution(scanned));
}

/** `try`: parse `text` as a ref of `kind` and run its check once. Writes nothing. */
export async function dreamTry(
	brain: string,
	kind: string,
	text: string,
	opts: CheckOptions = {},
): Promise<TryResult> {
	const { cfg } = open(brain);
	const ref = parseRef(cfg, kind, text);
	const [state, done] = await runOne(cfg, ref, opts);
	return { ref, argv: argv(cfg, ref, opts), state, done };
}

/** `candidates`: classify active streams for promotion from cached checks; runs no checks. */
export function dreamCandidates(
	brain: string,
	opts: ClockOptions = {},
): CandidatesReport {
	const { dir, cfg, layout } = open(brain);
	const scanned = scan(dir, cfg, layout, opts.now ?? new Date());
	return classify(scanned, loadState(dir), cfg.raw.thresholds.quiet_days);
}

/** `status`: the newest report, its run commit, uncommitted paths and "Needs a human" items. */
export function dreamStatus(brain: string): StatusReport {
	return status(existingBrain(brain));
}

/** Options for `harvest`. */
export interface HarvestOptions extends ClockOptions {
	/** Home directory kept out of `state.json` session keys (default: the user's). */
	home?: string | null;
}

/**
 * `harvest`: new messages from idle agent transcripts and changed memory files named by
 * `[harvest]`; records what was returned so the next call returns only what is new.
 */
export function dreamHarvest(
	brain: string,
	opts: HarvestOptions = {},
): HarvestReport {
	const { dir, cfg } = open(brain);
	const home = opts.home === undefined ? homedir() : opts.home;
	const st = loadState(dir, home);
	const asOf = defaultAsOf(cfg, opts.now ?? new Date());
	const h = harvest(dir, cfg, st, asOf, home);
	recordHarvest(st, h);
	saveState(dir, st);
	return h.report;
}

/** `review`: durable docs by review due date, what to review this run, and source changes. */
export function dreamReview(
	brain: string,
	opts: ClockOptions = {},
): ReviewReport {
	const { dir, cfg, layout } = open(brain);
	return schedule(dir, cfg, layout, loadState(dir), opts.now ?? new Date());
}

export interface ReviewedOptions extends ClockOptions {
	/** What the review found or changed. */
	note?: string;
	/** `REPO=SHA`: the commit of a DREAM.md repo the docs were checked against. */
	at?: string[];
}

/** `reviewed`: record a review of each brain-relative file and adapt its interval. */
export function dreamReviewed(
	brain: string,
	files: string[],
	outcome: Outcome,
	opts: ReviewedOptions = {},
): Record<string, unknown> {
	const b = open(brain);
	const { dir, cfg } = b;
	const st = loadState(dir);
	const at = resolveAt(dir, cfg, (opts.at ?? []).map(parseAt));
	const docs = files.map((f) => f.replace(/^(\.\/)+/, ""));
	const finding = { outcome, note: opts.note ?? null, at };
	const recs = recordAll(
		dir,
		cfg,
		b.layout,
		st,
		docs,
		finding,
		opts.now ?? new Date(),
	);
	saveState(dir, st);
	return Object.fromEntries(
		Object.entries(recs).map(([f, r]) => [f, reviewRecordJson(r)]),
	);
}

/** `links`, DREAM.md's part: refs cited in two or more sections. */
export function dreamRefLinks(brain: string): RefLink[] {
	const b = open(brain);
	return refLinks(b.dir, b.cfg, b.layout);
}

/** Streams of the brain that are active and cite uruk ticket `id` (for the close nudge). */
export function dreamStreamsCiting(
	brain: string,
	id: string,
	opts: ClockOptions = {},
): string[] {
	const b = open(brain);
	const report = scan(b.dir, b.cfg, b.layout, opts.now ?? new Date());
	return [...ticketStreams(report)]
		.filter(([, ids]) => ids.has(id))
		.map(([name]) => name);
}

/** `due`: whether the brain needs dreaming, with reasons. Writes nothing. */
export async function dreamDue(
	brain: string,
	opts: Omit<DueInputs, "now" | "home"> & { now?: Date; home?: string },
): Promise<DueReport> {
	const { dir, cfg, layout } = open(brain);
	const home = opts.home ?? homedir();
	return due(dir, cfg, layout, loadState(dir, home), {
		...opts,
		now: opts.now ?? new Date(),
		home,
	});
}
