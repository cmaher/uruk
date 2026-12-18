import type { TicketDetail } from "@uruk/contract";
import { settled, useApiMutation } from "../api/queries.js";
import { AddForm } from "../components/AddForm.js";

export const WEB_AUTHOR = "web";

/** Activity timeline (oldest first) with an "add note" box. */
export function Activity({ ticket }: { ticket: TicketDetail }) {
	const add = useApiMutation("addActivity");
	return (
		<section>
			<h2 className="text-sm font-semibold opacity-70">Activity</h2>
			<ul className="timeline timeline-vertical timeline-compact">
				{ticket.activities.map((a) => (
					<li key={`${a.timestamp}-${a.author}-${a.message}`}>
						<div className="timeline-start text-xs opacity-60">
							{new Date(a.timestamp).toLocaleString()} · {a.author}
						</div>
						{/* Line breaks kept; multi-line messages (logs, output) in monospace. */}
						<div
							className={`timeline-end timeline-box whitespace-pre-wrap text-sm [overflow-wrap:anywhere] ${a.message.includes("\n") ? "font-mono" : ""}`}
						>
							{a.message}
						</div>
						<hr />
					</li>
				))}
			</ul>
			<AddForm
				className="mt-1"
				multiline
				label="note"
				placeholder="Add a note…"
				submitLabel="Add note"
				onAdd={(message) =>
					settled(
						add.mutateAsync({
							params: { ref: ticket.id },
							body: { author: WEB_AUTHOR, message },
						}),
					)
				}
			/>
		</section>
	);
}
