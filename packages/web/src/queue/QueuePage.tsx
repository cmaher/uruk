import { useQueryClient } from "@tanstack/react-query";
import type { QueueItem } from "@uruk/contract";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
	apiKey,
	settled,
	useApiMutation,
	useApiQuery,
} from "../api/queries.js";
import { AddForm } from "../components/AddForm.js";
import { Loaded } from "../components/Loaded.js";
import { RankList } from "../components/RankList.js";
import type { Placement } from "../components/rank.js";
import { StatusChip } from "../components/StatusChip.js";

const DEFAULT_QUEUE = "main";

/** The item with `id` moved before/after `target` in a plain ordered list. */
export function moveItem<T extends { id: string }>(
	items: readonly T[],
	id: string,
	target: string,
	placement: Placement,
): T[] {
	const moved = items.find((i) => i.id === id);
	if (!moved || id === target) return [...items];
	const rest = items.filter((i) => i.id !== id);
	const at = rest.findIndex((i) => i.id === target);
	if (at < 0) return [...items];
	rest.splice(placement === "before" ? at : at + 1, 0, moved);
	return rest.map((item, i) => ({ ...item, position: i + 1 }));
}

/** Ticket IDs typed into the add field: separated by spaces and/or commas. */
export function parseIds(text: string): string[] {
	return text.split(/[\s,]+/).filter(Boolean);
}

const COUNT_LABELS = [
	["ready", "ready"],
	["blocked", "blocked"],
	["in_progress", "working"],
	["to_verify", "to verify"],
] as const;

function Counts({ item }: { item: QueueItem }) {
	const shown = COUNT_LABELS.filter(([key]) => item.counts[key] > 0);
	if (shown.length === 0) return <span className="text-xs opacity-60">—</span>;
	return (
		<span className="flex gap-2 text-xs opacity-80">
			{shown.map(([key, label]) => (
				<span key={key}>
					{item.counts[key]} {label}
				</span>
			))}
		</span>
	);
}

/**
 * `/queue/:name` (default `main`): a queue's items in order, drag (or Alt+↑/↓)
 * to reorder, remove, add by ticket IDs. Refetched on `queue` and `ticket` events.
 */
export function QueuePage() {
	const name = useParams().name ?? DEFAULT_QUEUE;
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [showClosed, setShowClosed] = useState(false);
	const queues = useApiQuery("listQueues");
	const input = {
		params: { name },
		...(showClosed && { query: { all: "true" as const } }),
	};
	const items = useApiQuery("listQueueItems", input);
	const add = useApiMutation("addQueueItems");
	const remove = useApiMutation("removeQueueItem");
	const listKey = apiKey("listQueueItems", input);
	// Optimistic: reorder the cached list at once, roll back if the server refuses.
	const rank = useApiMutation("rankQueueItem", {
		onMutate: async (req) => {
			await queryClient.cancelQueries({ queryKey: listKey });
			const previous = queryClient.getQueryData<QueueItem[]>(listKey);
			const body = req.body;
			const id = req.params?.ref;
			if (previous && id && body) {
				const [placement, target] =
					"before" in body && body.before !== undefined
						? (["before", body.before] as const)
						: (["after", body.after ?? ""] as const);
				queryClient.setQueryData(
					listKey,
					moveItem(previous, id, target, placement),
				);
			}
			return { previous };
		},
		onError: (_e, _req, context) => {
			if (context?.previous)
				queryClient.setQueryData(listKey, context.previous);
		},
	});
	const move = (id: string, target: string, placement: Placement) =>
		rank.mutate({
			params: { name, ref: id },
			body: placement === "before" ? { before: target } : { after: target },
		});
	const names = (queues.data ?? []).map((q) => q.name);
	if (!names.includes(name)) names.push(name);
	return (
		<section className="max-w-4xl space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<h1 className="text-lg font-semibold">Queue</h1>
				{names.length > 1 && (
					<select
						className="select select-sm w-44"
						aria-label="queue"
						value={name}
						onChange={(e) => navigate(`/queue/${e.target.value}`)}
					>
						{names.map((n) => (
							<option key={n} value={n}>
								{n}
							</option>
						))}
					</select>
				)}
				<label className="label cursor-pointer gap-2 text-sm">
					<input
						type="checkbox"
						className="checkbox checkbox-xs"
						checked={showClosed}
						onChange={(e) => setShowClosed(e.target.checked)}
					/>
					Show closed
				</label>
			</div>
			<Loaded query={items}>
				{(rows) =>
					rows.length === 0 ? (
						<p className="opacity-70">Queue {name} is empty.</p>
					) : (
						<RankList
							label="queue items"
							items={rows}
							onMove={move}
							render={(item) => (
								<>
									<span className="w-6 text-right opacity-60">
										{item.position}
									</span>
									<Link className="link font-mono" to={`/t/${item.id}`}>
										{item.id}
									</Link>
									<StatusChip status={item.status} />
									<span className="list-col-grow truncate" title={item.title}>
										{item.title}
									</span>
									<Counts item={item} />
									<button
										type="button"
										className="btn btn-ghost btn-xs"
										aria-label={`remove ${item.id}`}
										onClick={() =>
											remove.mutate({ params: { name, ref: item.id } })
										}
									>
										✕
									</button>
								</>
							)}
						/>
					)
				}
			</Loaded>
			<AddForm
				label="Add ticket"
				placeholder="Add tickets: IDs separated by spaces or commas"
				onAdd={(text) =>
					settled(
						add.mutateAsync({
							params: { name },
							body: { tickets: parseIds(text) },
						}),
					)
				}
			/>
		</section>
	);
}
