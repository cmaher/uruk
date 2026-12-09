import type { TicketDetail } from "@uruk/contract";
import { useState } from "react";
import { useApiMutation } from "../api/queries.js";

export const WEB_AUTHOR = "web";

/** Activity timeline (oldest first) with an "add note" box. */
export function Activity({ ticket }: { ticket: TicketDetail }) {
	const add = useApiMutation("addActivity");
	const [note, setNote] = useState("");
	return (
		<section>
			<h2 className="text-sm font-semibold opacity-70">Activity</h2>
			<ul className="timeline timeline-vertical timeline-compact">
				{ticket.activities.map((a) => (
					<li key={`${a.timestamp}-${a.author}-${a.message}`}>
						<div className="timeline-start text-xs opacity-60">
							{new Date(a.timestamp).toLocaleString()} · {a.author}
						</div>
						<div className="timeline-end timeline-box whitespace-pre-wrap text-sm">
							{a.message}
						</div>
						<hr />
					</li>
				))}
			</ul>
			<form
				className="mt-1 flex gap-1"
				onSubmit={(e) => {
					e.preventDefault();
					const message = note.trim();
					if (!message) return;
					add.mutate(
						{
							params: { ref: ticket.id },
							body: { author: WEB_AUTHOR, message },
						},
						{ onSuccess: () => setNote("") },
					);
				}}
			>
				<textarea
					className="textarea textarea-xs flex-1"
					aria-label="note"
					placeholder="Add a note…"
					value={note}
					onChange={(e) => setNote(e.target.value)}
				/>
				<button type="submit" className="btn btn-xs" disabled={add.isPending}>
					Add note
				</button>
			</form>
		</section>
	);
}
