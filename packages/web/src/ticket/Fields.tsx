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
import { TicketPicker } from "../components/TicketPicker.js";

const PRIORITIES = [0, 1, 2, 3, 4] as const;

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
	const features = useApiQuery("listFeatures", {});
	return (
		<div className="grid gap-1">
			<Field label="status">
				<select
					className="select select-xs"
					aria-label="status"
					value={ticket.status}
					onChange={(e) => onStatus(e.target.value as TicketDetail["status"])}
				>
					{TICKET_STATUSES.map((s) => (
						<option key={s}>{s}</option>
					))}
				</select>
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
				<select
					className="select select-xs"
					aria-label="priority"
					value={ticket.priority}
					onChange={(e) => update({ priority: Number(e.target.value) })}
				>
					{PRIORITIES.map((p) => (
						<option key={p} value={p}>
							P{p}
						</option>
					))}
				</select>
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
				<select
					className="select select-xs"
					aria-label="feature"
					value={ticket.feature ?? ""}
					onChange={(e) => update({ feature: e.target.value || null })}
				>
					<option value="">none</option>
					{features.data?.map((f) => (
						<option key={f.id} value={f.id}>
							{f.id} {f.title}
						</option>
					))}
				</select>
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
