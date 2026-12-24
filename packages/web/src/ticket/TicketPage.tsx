import type { MoveTicketResponse, TicketDetail } from "@uruk/contract";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useApiQuery } from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";
import { Loaded, useParam } from "../components/Loaded.js";
import { ForceCloseDialog, MoveDialog, MovedDialog } from "./Actions.js";
import { Activity } from "./Activity.js";
import { Body } from "./Body.js";
import { Children } from "./Children.js";
import { Edges } from "./Edges.js";
import { Fields } from "./Fields.js";
import { HeldBy } from "./HeldBy.js";
import { MetaTable } from "./MetaTable.js";
import { useTicketUpdate } from "./useTicketUpdate.js";

/**
 * `/t/:ticketId`. An alias or retired ID is fetched once, then replaced by
 * `/t/<canonical>`, so the page (and live invalidation) always works on the
 * canonical ID's cache entry.
 */
export function TicketPage() {
	const ref = useParam("ticketId");
	const ticket = useApiQuery("getTicket", { params: { ref } });
	const navigate = useNavigate();
	const canonical = ticket.data?.id;
	// Above the redirect: a move re-keys the ticket, so the page lands on the
	// new ID and the detail view (and its dialog) remounts.
	const [moved, setMoved] = useState<MoveTicketResponse | null>(null);
	useEffect(() => {
		if (canonical && canonical !== ref) {
			void navigate(`/t/${canonical}`, { replace: true });
		}
	}, [canonical, ref, navigate]);
	return (
		<>
			<Loaded query={ticket}>
				{(t) =>
					t.id === ref ? (
						<TicketDetailView ticket={t} onMoved={setMoved} />
					) : (
						<span className="loading loading-dots" />
					)
				}
			</Loaded>
			{moved && <MovedDialog result={moved} onClose={() => setMoved(null)} />}
		</>
	);
}

function TicketDetailView({
	ticket,
	onMoved,
}: {
	ticket: TicketDetail;
	onMoved: (result: MoveTicketResponse) => void;
}) {
	const update = useTicketUpdate(ticket.id);
	const [dialog, setDialog] = useState<"move" | "force" | null>(null);
	const openChildren = ticket.children_total > ticket.children_closed;

	const setStatus = (status: TicketDetail["status"]) => {
		if (status === "closed" && openChildren) setDialog("force");
		else update({ status });
	};

	return (
		<article className="grid gap-4 lg:grid-cols-[1fr_20rem]">
			<div className="min-w-0 space-y-4">
				<header className="flex flex-wrap items-baseline gap-2">
					<span className="font-mono opacity-60">{ticket.id}</span>
					<InlineText
						label="title"
						className="flex-1 text-lg font-semibold"
						value={ticket.title}
						onSave={(title) => update({ title })}
					/>
				</header>
				<Body body={ticket.body} onSave={(body) => update({ body })} />
				<Children ticket={ticket} />
				<Edges ticket={ticket} />
				<Activity ticket={ticket} />
			</div>
			<aside className="space-y-4">
				<div className="flex flex-wrap gap-1">
					<button
						type="button"
						className="btn btn-sm"
						onClick={() => setDialog("move")}
					>
						Move to project…
					</button>
					{ticket.status !== "closed" && (
						<button
							type="button"
							className="btn btn-sm"
							onClick={() => setStatus("closed")}
						>
							Close
						</button>
					)}
				</div>
				<HeldBy ticket={ticket} />
				<Fields ticket={ticket} update={update} onStatus={setStatus} />
				<MetaTable ticket={ticket} />
			</aside>
			{dialog === "move" && (
				<MoveDialog
					ticket={ticket}
					onClose={() => setDialog(null)}
					onMoved={onMoved}
				/>
			)}
			{dialog === "force" && (
				<ForceCloseDialog
					ticket={ticket}
					onConfirm={() => update({ status: "closed", force: true })}
					onClose={() => setDialog(null)}
				/>
			)}
		</article>
	);
}
