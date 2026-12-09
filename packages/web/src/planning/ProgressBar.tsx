import { TICKET_STATUSES } from "@uruk/contract";
import { progress, type TicketCounts } from "./progress.js";

/** Progress bar (closed/total) plus per-status ticket counts. */
export function ProgressBar({ counts }: { counts: TicketCounts }) {
	const p = progress(counts);
	return (
		<div className="flex items-center gap-2 text-xs">
			<progress
				className="progress progress-success w-24"
				value={p.closed}
				max={Math.max(p.total, 1)}
				aria-label="progress"
			/>
			<span data-testid="progress">
				{p.closed}/{p.total} ({p.percent}%)
			</span>
			<span className="flex flex-wrap gap-1 opacity-60" data-testid="counts">
				{TICKET_STATUSES.map((s) => (
					<span key={s}>
						{s.replace("_", " ")} {counts[s] ?? 0}
					</span>
				))}
			</span>
		</div>
	);
}
