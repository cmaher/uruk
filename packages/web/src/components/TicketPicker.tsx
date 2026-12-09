import { useState } from "react";
import { useApiQuery } from "../api/queries.js";
import { isComposing } from "./keys.js";

const MAX_MATCHES = 8;

/**
 * Picks a ticket by ID or title from the project's (or, without one, every
 * project's) tickets, every status and children included, showing at most
 * the first 8 matches; typing an exact ID from another project also works.
 */
export function TicketPicker({
	project,
	onPick,
	label,
	exclude = [],
}: {
	project?: string;
	onPick: (id: string) => void;
	label: string;
	exclude?: readonly string[];
}) {
	const [text, setText] = useState("");
	const tickets = useApiQuery("listTickets", {
		query: project ? { project, all: "true" } : { all: "true" },
	});
	const needle = text.trim().toLowerCase();
	const matches = needle
		? (tickets.data ?? [])
				.filter(
					(t) =>
						!exclude.includes(t.id) &&
						(t.id.toLowerCase().includes(needle) ||
							t.title.toLowerCase().includes(needle)),
				)
				.slice(0, MAX_MATCHES)
		: [];
	const pick = (id: string) => {
		setText("");
		onPick(id);
	};
	return (
		<div className="relative">
			<input
				className="input input-xs w-full"
				placeholder={label}
				aria-label={label}
				value={text}
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					if (isComposing(e.nativeEvent)) return;
					// Escape closes this picker's list first, not the dialog around it.
					if (e.key === "Escape" && text) {
						e.preventDefault();
						setText("");
						return;
					}
					if (e.key !== "Enter" || !needle) return;
					e.preventDefault();
					pick(matches[0]?.id ?? text.trim());
				}}
			/>
			{matches.length > 0 && (
				<ul className="menu menu-xs absolute z-10 w-full rounded-box bg-base-100 shadow">
					{matches.map((t) => (
						<li key={t.id}>
							<button type="button" onClick={() => pick(t.id)}>
								<span className="font-mono">{t.id}</span>
								<span className="truncate">{t.title}</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
