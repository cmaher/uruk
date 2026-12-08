/**
 * `@uruk/dream`: the mechanical half of the brain:dream skill, ported from `ur dream`. One
 * function per subcommand, each returning the JSON-able result `ur dream <sub>` printed. Every
 * function takes the brain directory; the caller resolves which brain.
 *
 * Only `check` writes, and only `<brain>/.dream/state.json`.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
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
import { DreamError } from "./errors.js";
import { Layout } from "./layout.js";
import { type LintReport, lint } from "./lint.js";
import {
	localDate,
	parseRef,
	type Ref,
	type RefsReport,
	scan,
} from "./refs.js";
import { loadState, saveState } from "./state.js";

export type {
	CheckOptions,
	CheckReport,
	TicketLookup,
	TicketStatus,
} from "./check.js";
export { TICKET_STATUSES } from "./check.js";
export { type RawConfig, ROLES, type Role } from "./config.js";
export { DreamError } from "./errors.js";
export type { LintReport } from "./lint.js";
export type { Ref, RefsReport, Stream } from "./refs.js";
export { OUTCOMES, type Outcome } from "./state.js";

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

/** `config`: the validated DREAM.md config block, defaults filled. */
export function dreamConfig(brain: string): RawConfig {
	return Config.load(existingBrain(brain)).raw;
}

/** `lint`: broken links, index gaps, orphans, long entries, empty and unlisted folders. */
export function dreamLint(brain: string): LintReport {
	const dir = existingBrain(brain);
	return lint(dir, Config.load(dir), Layout.load(dir));
}

/** `refs`: scratch streams with their status, refs and last change. */
export function dreamRefs(brain: string, opts: ClockOptions = {}): RefsReport {
	const dir = existingBrain(brain);
	return scan(dir, Config.load(dir), Layout.load(dir), opts.now ?? new Date());
}

/**
 * `check`: run checks for active streams' refs (refs cached as done are skipped) and record the
 * results in `<brain>/.dream/state.json`.
 */
export async function dreamCheck(
	brain: string,
	opts: CheckOptions & ClockOptions = {},
): Promise<CheckReport> {
	const dir = existingBrain(brain);
	const cfg = Config.load(dir);
	const st = loadState(dir);
	const now = opts.now ?? new Date();
	const today = localDate(now);
	const scanned = scan(dir, cfg, Layout.load(dir), now);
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
	const cfg = Config.load(existingBrain(brain));
	const ref = parseRef(cfg, kind, text);
	const [state, done] = await runOne(cfg, ref, opts);
	return { ref, argv: argv(cfg, ref, opts), state, done };
}
