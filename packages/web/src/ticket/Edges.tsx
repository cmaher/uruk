import type { TicketDetail } from "@uruk/contract";
import { Link } from "react-router";
import { useApiMutation } from "../api/queries.js";
import { TicketPicker } from "../components/TicketPicker.js";

type EdgeList = "blockedBy" | "blocks" | "links";

const TITLES: Readonly<Record<EdgeList, string>> = {
	blockedBy: "Blocked by",
	blocks: "Blocks",
	links: "Links",
};

/** Blocked-by, blocks and links, each with a picker to add and × to remove. */
export function Edges({ ticket }: { ticket: TicketDetail }) {
	const addBlock = useApiMutation("addBlock");
	const removeBlock = useApiMutation("removeBlock");
	const addLink = useApiMutation("addLink");
	const removeLink = useApiMutation("removeLink");
	const id = ticket.id;

	const others = (list: EdgeList) =>
		ticket.edges
			.filter((e) =>
				list === "links"
					? e.kind === "relates_to"
					: e.kind === "blocks" &&
						e.direction === (list === "blocks" ? "outgoing" : "incoming"),
			)
			.map((e) => e.other);

	// `blocks` edges are stored on the blocked ticket: ref is blocked by blockerRef.
	const edit = (list: EdgeList, other: string, add: boolean) => {
		if (list === "links") {
			(add ? addLink : removeLink).mutate({
				params: { ref: id, otherRef: other },
			});
			return;
		}
		const params =
			list === "blockedBy"
				? { ref: id, blockerRef: other }
				: { ref: other, blockerRef: id };
		(add ? addBlock : removeBlock).mutate({ params });
	};

	return (
		<section className="grid gap-2 sm:grid-cols-3">
			{(Object.keys(TITLES) as EdgeList[]).map((list) => {
				const ids = others(list);
				return (
					<div key={list}>
						<h2 className="text-sm font-semibold opacity-70">{TITLES[list]}</h2>
						<ul aria-label={TITLES[list]}>
							{ids.map((other) => (
								<li key={other} className="flex items-center gap-1">
									<Link className="link font-mono" to={`/t/${other}`}>
										{other}
									</Link>
									<button
										type="button"
										className="btn btn-ghost btn-xs"
										aria-label={`remove ${other} from ${TITLES[list]}`}
										onClick={() => edit(list, other, false)}
									>
										×
									</button>
								</li>
							))}
						</ul>
						<TicketPicker
							project={ticket.project}
							label={`add to ${TITLES[list]}`}
							exclude={[id, ...ids]}
							onPick={(other) => edit(list, other, true)}
						/>
					</div>
				);
			})}
		</section>
	);
}
