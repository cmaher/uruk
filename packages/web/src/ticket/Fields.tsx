import {
	TICKET_STATUSES,
	TICKET_TYPES,
	type TicketDetail,
	type UpdateTicketRequest,
} from "@uruk/contract";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useApiQuery } from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";
import { StatusChip } from "../components/StatusChip.js";
import {
	FeatureSelect,
	PrioritySelect,
	StatusSelect,
} from "../components/selects.js";
import { TicketPicker } from "../components/TicketPicker.js";

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex items-center gap-2">
			<span className="w-16 shrink-0 text-xs uppercase opacity-60">
				{label}
			</span>
			<div className="min-w-0 flex-1">{children}</div>
		</div>
	);
}

/**
 * Field editors. Status changes go through `onStatus` so closing can ask for
 * force when children are open.
 */
export function Fields({
	ticket,
	update,
	onStatus,
}: {
	ticket: TicketDetail;
	update: (body: UpdateTicketRequest) => void;
	onStatus: (status: TicketDetail["status"]) => void;
}) {
	const repos = useApiQuery("listRepos", { params: { key: ticket.project } });
	return (
		<div className="grid gap-1">
			<Field label="status">
				<span className="inline-flex items-center gap-1">
					<StatusChip status={ticket.status} />
					<StatusSelect
						label="status"
						statuses={TICKET_STATUSES}
						value={ticket.status}
						onChange={onStatus}
					/>
				</span>
			</Field>
			<Field label="type">
				<select
					className="select select-xs"
					aria-label="type"
					value={ticket.type}
					onChange={(e) => update({ type: e.target.value })}
				>
					{TICKET_TYPES.map((t) => (
						<option key={t}>{t}</option>
					))}
				</select>
			</Field>
			<Field label="priority">
				<PrioritySelect
					label="priority"
					value={ticket.priority}
					onChange={(priority) => update({ priority })}
				/>
			</Field>
			<Field label="repo">
				<select
					className="select select-xs"
					aria-label="repo"
					value={ticket.repo ?? ""}
					onChange={(e) => update({ repo: e.target.value || null })}
				>
					<option value="">none</option>
					{repos.data?.map((r) => (
						<option key={r.name}>{r.name}</option>
					))}
				</select>
			</Field>
			<Field label="feature">
				<FeatureSelect
					label="feature"
					value={ticket.feature}
					onChange={(feature) => update({ feature })}
				/>
			</Field>
			<Field label="parent">
				{ticket.parent ? (
					<span className="flex items-center gap-1">
						<Link className="link font-mono" to={`/t/${ticket.parent}`}>
							{ticket.parent}
						</Link>
						<button
							type="button"
							className="btn btn-ghost btn-xs"
							onClick={() => update({ parent: null })}
						>
							clear
						</button>
					</span>
				) : (
					<TicketPicker
						project={ticket.project}
						label="set parent"
						exclude={[ticket.id]}
						onPick={(parent) => update({ parent })}
					/>
				)}
			</Field>
			<Field label="branch">
				<InlineText
					label="branch"
					className="font-mono text-sm"
					value={ticket.branch ?? ""}
					allowEmpty
					onSave={(branch) => update({ branch: branch || null })}
				/>
			</Field>
		</div>
	);
}
