import type { TicketDetail, TicketListItem } from "@uruk/contract";
import { useState } from "react";
import { Link } from "react-router";
import { apiKey, useApiMutation, useApiQuery } from "../api/queries.js";
import { RankList } from "../components/RankList.js";
import { byRank, useOptimisticRank } from "../components/rank.js";

const ALL_STATUSES = "open,in_progress,closed";

/** Direct children in rank order: drag (or Alt+↑/↓) to rank, plus "add child". */
export function Children({ ticket }: { ticket: TicketDetail }) {
	const input = { query: { parent: ticket.id, status: ALL_STATUSES } };
	const children = useApiQuery("listTickets", input);
	const move = useOptimisticRank<TicketListItem>(
		"rankTicket",
		apiKey("listTickets", input),
		() => true,
	);
	const create = useApiMutation("createTicket");
	const [title, setTitle] = useState("");
	const sorted = [...(children.data ?? [])].sort(byRank);
	return (
		<section>
			<h2 className="text-sm font-semibold opacity-70">
				Children ({ticket.children_closed}/{ticket.children_total} closed)
			</h2>
			<RankList
				label="children"
				items={sorted}
				onMove={move}
				render={(c) => (
					<>
						<Link className="link font-mono" to={`/t/${c.id}`}>
							{c.id}
						</Link>
						<span className="truncate">{c.title}</span>
						<span className="badge badge-xs">{c.status}</span>
					</>
				)}
			/>
			<form
				className="mt-1 flex gap-1"
				onSubmit={(e) => {
					e.preventDefault();
					const text = title.trim();
					if (!text) return;
					create.mutate(
						{
							body: { project: ticket.project, title: text, parent: ticket.id },
						},
						{ onSuccess: () => setTitle("") },
					);
				}}
			>
				<input
					className="input input-xs flex-1"
					aria-label="new child title"
					placeholder="Add child…"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
				/>
				<button
					type="submit"
					className="btn btn-xs"
					disabled={create.isPending}
				>
					Add
				</button>
			</form>
		</section>
	);
}
