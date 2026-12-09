import { useQueryClient } from "@tanstack/react-query";
import {
	routes,
	TICKET_STATUSES,
	type UpdateTicketRequest,
} from "@uruk/contract";
import { useState } from "react";
import { formatError } from "../api/client.js";
import {
	invalidateForChange,
	useApiClient,
	useApiQuery,
} from "../api/queries.js";
import { Modal } from "../components/Modal.js";
import {
	FeatureSelect,
	PrioritySelect,
	StatusSelect,
} from "../components/selects.js";
import { TicketPicker } from "../components/TicketPicker.js";
import { ProjectOptions } from "../projects/label.js";
import { useToasts } from "../toast.js";

/** Requests a bulk action keeps in flight at once (browsers queue the rest anyway, and time them out). */
export const BULK_CONCURRENCY = 6;

/** `Promise.allSettled(items.map(call))`, with at most `limit` calls in flight. */
export async function settleLimited<T>(
	items: readonly T[],
	call: (item: T) => Promise<unknown>,
	limit = BULK_CONCURRENCY,
): Promise<PromiseSettledResult<unknown>[]> {
	const results: PromiseSettledResult<unknown>[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			try {
				results[i] = { status: "fulfilled", value: await call(items[i] as T) };
			} catch (reason) {
				results[i] = { status: "rejected", reason };
			}
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	return results;
}

/** Outcome of one action over many tickets: which IDs failed and why. */
export function bulkSummary(
	action: "update" | "move",
	ids: readonly string[],
	results: readonly PromiseSettledResult<unknown>[],
): { ok: string | null; failed: string | null } {
	const failures = results.flatMap((r, i) =>
		r.status === "rejected" ? [`${ids[i]} (${formatError(r.reason)})`] : [],
	);
	const done = ids.length - failures.length;
	return {
		ok: done > 0 ? `${action}d ${done} ticket${done === 1 ? "" : "s"}` : null,
		failed:
			failures.length > 0
				? `${action} failed for ${failures.length} of ${ids.length}: ${failures.join(", ")}`
				: null,
	};
}

/**
 * Actions on the selected rows. Each ticket is its own request, so some may
 * fail: the toast names every failed ID with its error, the rest stay
 * applied, and the lists refetch either way.
 */
export function BulkBar({
	ids,
	onDone,
}: {
	ids: readonly string[];
	onDone: () => void;
}) {
	const client = useApiClient();
	const queryClient = useQueryClient();
	const toasts = useToasts();
	const projects = useApiQuery("listProjects");
	const [busy, setBusy] = useState(false);
	const [parentPicker, setParentPicker] = useState(false);
	const [moveTo, setMoveTo] = useState<string | null>(null);

	const run = async (
		action: "update" | "move",
		call: (id: string) => Promise<unknown>,
		everything = false,
	) => {
		setBusy(true);
		const results = await settleLimited(ids, call);
		setBusy(false);
		const { ok, failed } = bulkSummary(action, ids, results);
		if (ok) toasts.info(ok);
		if (failed) toasts.error(failed);
		// A move re-keys tickets: refetch everything rather than chase IDs.
		await (everything
			? queryClient.invalidateQueries()
			: invalidateForChange(queryClient, "ticket", ids));
		onDone();
	};
	const update = (body: UpdateTicketRequest) =>
		run("update", (id) =>
			client.call(routes.updateTicket, { params: { ref: id }, body }),
		);
	const move = (project: string) =>
		run(
			"move",
			(id) =>
				client.call(routes.moveTicket, {
					params: { ref: id },
					body: { project, children: true },
				}),
			true,
		);

	return (
		<div
			role="toolbar"
			className="flex flex-wrap items-center gap-2 rounded-box bg-base-200 px-2 py-1 text-sm"
			aria-label="bulk actions"
		>
			<span>{ids.length} selected</span>
			<StatusSelect
				label="set status"
				className="select-xs w-32"
				statuses={TICKET_STATUSES}
				placeholder="Status…"
				disabled={busy}
				onChange={(status) => void update({ status })}
			/>
			<PrioritySelect
				label="set priority"
				className="select-xs w-28"
				placeholder="Priority…"
				disabled={busy}
				onChange={(priority) => void update({ priority })}
			/>
			<FeatureSelect
				label="set feature"
				className="select-xs w-36"
				placeholder="Feature…"
				disabled={busy}
				onChange={(feature) => void update({ feature })}
			/>
			<button
				type="button"
				className="btn btn-xs"
				disabled={busy}
				onClick={() => setParentPicker(true)}
			>
				Parent…
			</button>
			<select
				className="select select-xs w-36"
				aria-label="move to project"
				disabled={busy}
				value=""
				onChange={(e) => setMoveTo(e.target.value)}
			>
				<option value="" disabled>
					Move to…
				</option>
				<ProjectOptions projects={projects.data} />
			</select>
			<button type="button" className="btn btn-ghost btn-xs" onClick={onDone}>
				Clear
			</button>
			{parentPicker && (
				<Modal
					title="Set parent"
					onClose={() => setParentPicker(false)}
					actions={
						<button
							type="button"
							className="btn"
							onClick={() => {
								setParentPicker(false);
								void update({ parent: null });
							}}
						>
							No parent
						</button>
					}
				>
					<TicketPicker
						label="parent"
						exclude={ids}
						onPick={(parent) => {
							setParentPicker(false);
							void update({ parent });
						}}
					/>
				</Modal>
			)}
			{moveTo && (
				<Modal
					title={`Move ${ids.length} ticket${ids.length === 1 ? "" : "s"} to ${moveTo}?`}
					onClose={() => setMoveTo(null)}
					actions={
						<button
							type="button"
							className="btn btn-warning"
							onClick={() => {
								setMoveTo(null);
								void move(moveTo);
							}}
						>
							Move
						</button>
					}
				>
					<p>
						Their children move with them, and every moved ticket gets a new ID
						(old IDs keep working).
					</p>
				</Modal>
			)}
		</div>
	);
}
