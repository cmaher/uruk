import { TICKET_STATUSES } from "@uruk/contract";

export type TicketCounts = Partial<
	Record<(typeof TICKET_STATUSES)[number], number>
>;

export interface Progress {
	closed: number;
	total: number;
	/** Whole percent closed; 0 when there are no tickets. */
	percent: number;
}

/** Closed over total tickets, from the server's per-status rollup counts. */
export function progress(counts: TicketCounts): Progress {
	const total = TICKET_STATUSES.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
	const closed = counts.closed ?? 0;
	return {
		closed,
		total,
		percent: total === 0 ? 0 : Math.floor((closed / total) * 100),
	};
}
