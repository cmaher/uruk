/** A ticket status chip; `to_verify` is amber (see `.status-to-verify` in index.css). */
export function StatusChip({ status }: { status: string }) {
	const tone = status === "to_verify" ? "status-to-verify" : "badge-ghost";
	return (
		<span className={`badge badge-xs ${tone}`} data-status={status}>
			{status}
		</span>
	);
}
