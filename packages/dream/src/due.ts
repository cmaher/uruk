/**
 * `due`: whether a brain needs dreaming, and why. Reads only: tickets go through the injected
 * lookup, transcripts are found the way `harvest` finds them, and nothing is written.
 */
import { DEFAULT_TICKET_KIND, type TicketLookup } from "./check.js";
import type { Config } from "./config.js";
import { DreamError } from "./errors.js";
import { parseDate } from "./files.js";
import { defaultAsOf, pendingTranscripts, type ReadError } from "./harvest.js";
import type { Layout } from "./layout.js";
import {
	daysBetween,
	isActive,
	localDate,
	type RefsReport,
	scan,
} from "./refs.js";
import type { State } from "./state.js";

/** Days after the last run when a dream is due, unless DREAM.md sets `thresholds.dream_days`. */
export const DEFAULT_DREAM_DAYS = 7;

export const DUE_REASONS = [
	"closed_refs",
	"days_since",
	"transcripts",
	"new_links",
] as const;
export type DueReason = (typeof DUE_REASONS)[number];

export interface Reason {
	reason: DueReason;
	detail: string;
}

export interface DueReport {
	due: boolean;
	reasons: Reason[];
	/** Transcript directories that could not be read. */
	errors: ReadError[];
}

export interface DueInputs {
	ticketLookup: TicketLookup;
	/** The DREAM.md ref kind whose refs are uruk tickets (default `ticket`). */
	ticketKind?: string;
	/** Cross-section links indexed since the last recorded dream run. */
	newLinks: number;
	now: Date;
	home: string | null;
}

export async function due(
	brain: string,
	cfg: Config,
	layout: Layout,
	st: State,
	inputs: DueInputs,
): Promise<DueReport> {
	const reasons: Reason[] = [];
	const report = scan(brain, cfg, layout, inputs.now);
	for (const [name, ids] of ticketStreams(report, inputs.ticketKind)) {
		const closed: string[] = [];
		for (const id of ids) {
			if ((await inputs.ticketLookup(id)) === "closed") closed.push(id);
		}
		if (closed.length > 0) {
			reasons.push({
				reason: "closed_refs",
				detail: `${name}: ${closed.join(", ")} closed`,
			});
		}
	}

	const days = cfg.raw.thresholds.dream_days ?? DEFAULT_DREAM_DAYS;
	if (st.last_run === null) {
		reasons.push({ reason: "days_since", detail: "no recorded dream run" });
	} else {
		const last = parseDate(st.last_run);
		if (last === null) {
			throw new DreamError(
				`.dream/state.json: last_run ${JSON.stringify(st.last_run)} is not a date`,
			);
		}
		const since = daysBetween(last, localDate(inputs.now));
		if (since >= days) {
			reasons.push({
				reason: "days_since",
				detail: `${since} days since the last dream (${last}; threshold ${days})`,
			});
		}
	}

	const pending = pendingTranscripts(
		brain,
		cfg,
		st,
		defaultAsOf(cfg, inputs.now),
		inputs.home,
	);
	if (pending.paths.length > 0) {
		reasons.push({
			reason: "transcripts",
			detail: `${pending.paths.length} unharvested transcript(s)`,
		});
	}

	if (inputs.newLinks > 0) {
		reasons.push({
			reason: "new_links",
			detail: `${inputs.newLinks} cross-project link(s) since the last dream run`,
		});
	}
	return { due: reasons.length > 0, reasons, errors: pending.errors };
}

/**
 * Each active stream's uruk ticket ids: its recorded and discovered refs of the ticket kind
 * (default `ticket`, as `check` uses) that parsed. Streams citing no ticket are left out.
 */
export function ticketStreams(
	report: RefsReport,
	ticketKind = DEFAULT_TICKET_KIND,
): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const [name, s] of Object.entries(report.streams)) {
		if (!isActive(s)) continue;
		const ids = new Set(
			[...s.recorded_refs, ...s.discovered_refs]
				.filter((r) => r.kind === ticketKind && r.problem === undefined)
				.map((r) => r.id),
		);
		if (ids.size > 0) out.set(name, ids);
	}
	return out;
}
