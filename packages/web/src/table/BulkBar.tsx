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
import { TicketPicker } from "../components/TicketPicker.js";
import { useToasts } from "../toast.js";

const PRIORITIES = [0, 1, 2, 3, 4] as const;
const NO_FEATURE = "__none__";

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
	const features = useApiQuery("listFeatures", {});
	const [busy, setBusy] = useState(false);
	const [parentPicker, setParentPicker] = useState(false);
	const [moveTo, setMoveTo] = useState<string | null>(null);

	const run = async (
		action: "update" | "move",
		call: (id: string) => Promise<unknown>,
		everything = false,
	) => {
		setBusy(true);
		const results = await Promise.allSettled(ids.map(call));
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
			<select
				className="select select-xs w-32"
				aria-label="set status"
				disabled={busy}
				value=""
				onChange={(e) =>
					void update({
						status: e.target.value as (typeof TICKET_STATUSES)[number],
					})
				}
			>
				<option value="" disabled>
					Status…
				</option>
				{TICKET_STATUSES.map((s) => (
					<option key={s}>{s}</option>
				))}
			</select>
			<select
				className="select select-xs w-28"
				aria-label="set priority"
				disabled={busy}
				value=""
				onChange={(e) => void update({ priority: Number(e.target.value) })}
			>
				<option value="" disabled>
					Priority…
				</option>
				{PRIORITIES.map((p) => (
					<option key={p} value={p}>
						P{p}
					</option>
				))}
			</select>
			<select
				className="select select-xs w-36"
				aria-label="set feature"
				disabled={busy}
				value=""
				onChange={(e) =>
					void update({
						feature: e.target.value === NO_FEATURE ? null : e.target.value,
					})
				}
			>
				<option value="" disabled>
					Feature…
				</option>
				<option value={NO_FEATURE}>none</option>
				{features.data?.map((f) => (
					<option key={f.id} value={f.id}>
						{f.id} {f.title}
					</option>
				))}
			</select>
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
				{projects.data?.map((p) => (
					<option key={p.key} value={p.key}>
						{p.key}
					</option>
				))}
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
