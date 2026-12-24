import type { TicketDetail } from "@uruk/contract";
import { Holder } from "../components/Holder.js";

/** The "Held by" line; nothing for an unclaimed ticket. */
export function HeldBy({ ticket }: { ticket: TicketDetail }) {
	if (!ticket.claim) return null;
	return (
		<section className="text-sm" aria-label="held by">
			<span className="opacity-70">Held by </span>
			<Holder claim={ticket.claim} />
		</section>
	);
}
