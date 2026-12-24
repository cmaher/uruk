import type { TicketClaim } from "@uruk/contract";

/** `Nm ago`, never negative (clocks may disagree with a remote server). */
export function minutesAgo(at: string, now: number): string {
	const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60000));
	return `${minutes}m ago`;
}

const WARN = "text-warning";

/**
 * `<name> (last seen 1m ago[, stale]) · worker w3 (Explore, active 2m ago[, quiet])`, as the CLI's `heldBy`; a stale
 * session and a quiet worker in the warning colour. A claim without a worker
 * (null, or absent from older servers) shows no worker part.
 */
export function Holder({
	claim,
	now = Date.now(),
}: {
	claim: TicketClaim;
	now?: number;
}) {
	const { worker } = claim;
	return (
		<span>
			<span className={claim.stale ? WARN : undefined}>
				{claim.name} (last seen {minutesAgo(claim.last_seen_at, now)}
				{claim.stale ? ", stale" : ""})
			</span>
			{worker && (
				<span>
					{" "}
					· worker {worker.name} (
					{worker.agent_type ? `${worker.agent_type}, ` : ""}active{" "}
					{minutesAgo(worker.last_seen_at, now)}
					{worker.quiet ? <span className={WARN}>, quiet</span> : null})
				</span>
			)}
		</span>
	);
}
