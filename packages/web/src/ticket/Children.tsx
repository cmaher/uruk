import {
	TICKET_STATUSES,
	type TicketDetail,
	type TicketListItem,
} from "@uruk/contract";
import { Link } from "react-router";
import {
	apiKey,
	settled,
	useApiMutation,
	useApiQuery,
} from "../api/queries.js";
import { AddForm } from "../components/AddForm.js";
import { RankList } from "../components/RankList.js";
import { byRank, useOptimisticRank } from "../components/rank.js";
import { StatusChip } from "../components/StatusChip.js";

const ALL_STATUSES = TICKET_STATUSES.join(",");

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
						<span className="list-col-grow truncate" title={c.title}>
							{c.title}
						</span>
						<StatusChip status={c.status} />
					</>
				)}
			/>
			<AddForm
				className="mt-1"
				label="new child title"
				placeholder="Add child…"
				onAdd={(title) =>
					settled(
						create.mutateAsync({
							body: { project: ticket.project, title, parent: ticket.id },
						}),
					)
				}
			/>
		</section>
	);
}
