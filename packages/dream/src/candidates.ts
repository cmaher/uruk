/**
 * `candidates`: classify active scratch streams for the Promote pass, from `refs` scan, the
 * cached checks in `.dream/state.json` (never re-run here) and `thresholds.quiet_days`. A ref
 * with no cached check counts as unknown (`unchecked`).
 */
import type { Source } from "./check.js";
import { compare } from "./files.js";
import {
	isActive,
	type Ref,
	type RefsReport,
	refKey,
	type Stream,
} from "./refs.js";
import type { State } from "./state.js";

/** State given to a ref `state.json` has never recorded. */
export const UNCHECKED = "unchecked";

export const CLASSIFICATIONS = [
	"candidate",
	"blocked",
	"possibly_abandoned",
	"active",
] as const;
/**
 * `candidate`: every ref done and quiet for the threshold. `blocked`: some ref unknown or never
 * checked. `possibly_abandoned`: no refs and quiet. `active`: anything else.
 */
export type Classification = (typeof CLASSIFICATIONS)[number];

export interface StreamRefState {
	ref: string;
	source: Source;
	state: string;
	done: boolean | null;
	/** `null` when the ref was never checked. */
	checked_at: string | null;
}

export interface BlockingRef {
	ref: string;
	state: string;
}

export interface StreamClass {
	classification: Classification;
	quiet_days: number | null;
	last_change: string | null;
	refs: StreamRefState[];
	/** Refs whose `done` is `null` or that were never checked; only when blocked. */
	blocked_by?: BlockingRef[];
}

export type CandidatesSummary = Record<Classification, number>;

export interface CandidatesReport {
	/** `thresholds.quiet_days` from the config. */
	quiet_days_threshold: number;
	summary: CandidatesSummary;
	streams: Record<string, StreamClass>;
	/** Streams not classified because their status is not `active`: stream → status. */
	inactive: Record<string, string>;
}

/** Classify every active stream in `report` from the cached checks in `state`. */
export function classify(
	report: RefsReport,
	state: State,
	threshold: number,
): CandidatesReport {
	const summary: CandidatesSummary = {
		candidate: 0,
		blocked: 0,
		possibly_abandoned: 0,
		active: 0,
	};
	const streams: Record<string, StreamClass> = {};
	const inactive: Record<string, string> = {};
	for (const name of Object.keys(report.streams).sort(compare)) {
		const stream = report.streams[name] as Stream;
		if (!isActive(stream)) {
			inactive[name] = stream.status ?? "";
			continue;
		}
		const c = classifyStream(stream, state, threshold);
		summary[c.classification] += 1;
		streams[name] = c;
	}
	return { quiet_days_threshold: threshold, summary, streams, inactive };
}

function refState(r: Ref, source: Source, state: State): StreamRefState {
	const ref = refKey(r);
	const c = state.refs[ref];
	return c
		? { ref, source, state: c.state, done: c.done, checked_at: c.checked_at }
		: { ref, source, state: UNCHECKED, done: null, checked_at: null };
}

function classifyStream(
	stream: Stream,
	state: State,
	threshold: number,
): StreamClass {
	const refs = [
		...stream.recorded_refs.map((r) => refState(r, "recorded", state)),
		...stream.discovered_refs.map((r) => refState(r, "discovered", state)),
	];
	const blockedBy = refs
		.filter((r) => r.done === null)
		.map((r) => ({ ref: r.ref, state: r.state }));
	const quiet = stream.quiet_days !== null && stream.quiet_days >= threshold;
	let classification: Classification;
	if (blockedBy.length > 0) classification = "blocked";
	else if (refs.length === 0)
		classification = quiet ? "possibly_abandoned" : "active";
	else if (quiet && refs.every((r) => r.done === true))
		classification = "candidate";
	else classification = "active";
	return {
		classification,
		quiet_days: stream.quiet_days,
		last_change: stream.last_change,
		refs,
		...(blockedBy.length > 0 ? { blocked_by: blockedBy } : {}),
	};
}
