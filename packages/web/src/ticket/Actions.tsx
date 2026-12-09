import type { MoveTicketResponse, TicketDetail } from "@uruk/contract";
import { useState } from "react";
import { useApiMutation, useApiQuery } from "../api/queries.js";
import { Modal } from "../components/Modal.js";

/** The old→new IDs of a finished move. */
export function MovedDialog({
	result,
	onClose,
}: {
	result: MoveTicketResponse;
	onClose: () => void;
}) {
	return (
		<Modal title="Moved" onClose={onClose} closeLabel="Close" actions={null}>
			<p className="mb-1 text-sm">Old IDs keep working as aliases.</p>
			<table className="table table-xs" aria-label="moved IDs">
				<tbody>
					{result.moved.map((m) => (
						<tr key={m.from}>
							<td className="font-mono">{m.from}</td>
							<td>→</td>
							<td className="font-mono">{m.to}</td>
						</tr>
					))}
				</tbody>
			</table>
		</Modal>
	);
}

/**
 * "Move to project…" with an include-children checkbox. The result goes to
 * `onMoved`, owned by TicketPage, because the move re-keys this ticket and the
 * page redirects to the new ID, unmounting this dialog.
 */
export function MoveDialog({
	ticket,
	onClose,
	onMoved,
}: {
	ticket: TicketDetail;
	onClose: () => void;
	onMoved: (result: MoveTicketResponse) => void;
}) {
	const projects = useApiQuery("listProjects");
	const move = useApiMutation("moveTicket");
	const [project, setProject] = useState("");
	const [children, setChildren] = useState(true);

	return (
		<Modal
			title={`Move ${ticket.id} to project`}
			onClose={onClose}
			actions={
				<button
					type="button"
					className="btn btn-warning"
					disabled={!project || move.isPending}
					onClick={() =>
						move.mutate(
							{ params: { ref: ticket.id }, body: { project, children } },
							{
								onSuccess: (result) => {
									onMoved(result);
									onClose();
								},
							},
						)
					}
				>
					Move
				</button>
			}
		>
			<div className="grid gap-2">
				<select
					className="select select-sm"
					aria-label="target project"
					value={project}
					onChange={(e) => setProject(e.target.value)}
				>
					<option value="">Choose a project…</option>
					{projects.data
						?.filter((p) => p.key !== ticket.project)
						.map((p) => (
							<option key={p.key} value={p.key}>
								{p.key} — {p.name}
							</option>
						))}
				</select>
				<label className="label text-sm">
					<input
						type="checkbox"
						className="checkbox checkbox-sm"
						checked={children}
						onChange={(e) => setChildren(e.target.checked)}
					/>
					Include children
				</label>
				<p className="text-xs opacity-70">
					The ticket gets a new ID in the target project.
				</p>
			</div>
		</Modal>
	);
}

/** Confirms closing a ticket whose children are still open (sends `force`). */
export function ForceCloseDialog({
	ticket,
	onConfirm,
	onClose,
}: {
	ticket: TicketDetail;
	onConfirm: () => void;
	onClose: () => void;
}) {
	const open = ticket.children_total - ticket.children_closed;
	return (
		<Modal
			title={`Close ${ticket.id}?`}
			onClose={onClose}
			actions={
				<button
					type="button"
					className="btn btn-error"
					onClick={() => {
						onConfirm();
						onClose();
					}}
				>
					Close anyway
				</button>
			}
		>
			<p className="text-sm">
				{open} child ticket{open === 1 ? " is" : "s are"} still open.
			</p>
		</Modal>
	);
}
