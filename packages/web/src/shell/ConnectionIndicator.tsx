import type { LiveStatus } from "../live/useLiveUpdates.js";

const LOOK: Readonly<Record<LiveStatus, { cls: string; label: string }>> = {
	connecting: { cls: "status-neutral", label: "connecting…" },
	open: { cls: "status-success", label: "live" },
	reconnecting: { cls: "status-warning", label: "reconnecting…" },
};

/** Small live-updates dot; the label is shown unless the stream is healthy. */
export function ConnectionIndicator({ status }: { status: LiveStatus }) {
	const { cls, label } = LOOK[status];
	return (
		<div
			className="flex items-center gap-1 text-xs opacity-70"
			title={`live updates: ${label}`}
			data-status={status}
		>
			<span className={`status ${cls}`} />
			{status !== "open" && <span>{label}</span>}
		</div>
	);
}
