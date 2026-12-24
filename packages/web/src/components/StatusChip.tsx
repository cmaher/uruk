/** daisyUI warning (amber) class for a `to_verify` status, else nothing. */
export function statusTone(
	status: string,
	component: "badge" | "select",
): string {
	return status === "to_verify" ? `${component}-warning` : "";
}

/** A ticket status badge; `to_verify` is amber and follows the theme. */
export function StatusChip({ status }: { status: string }) {
	const tone = statusTone(status, "badge");
	return (
		<span className={`badge badge-xs${tone && ` ${tone}`}`}>{status}</span>
	);
}
