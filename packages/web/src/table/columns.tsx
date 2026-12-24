import {
	PRIORITIES,
	type SortField,
	TICKET_STATUSES,
	TICKET_TYPES,
	type Ticket,
	type UpdateTicketRequest,
} from "@uruk/contract";
import type { ReactNode } from "react";
import { StatusChip } from "../components/StatusChip.js";
import type { ViewColumn } from "../views/working.js";

/** A table row: a ticket from the query, or a child shown under an expanded epic. */
export interface TableRow {
	ticket: Ticket;
	depth: number;
	/** Row key: the ID, prefixed by the expanded parent for children. */
	key: string;
}

export const COLUMN_LABELS: Readonly<Record<ViewColumn, string>> = {
	id: "ID",
	title: "Title",
	status: "Status",
	type: "Type",
	priority: "Prio",
	project: "Project",
	repo: "Repo",
	feature: "Feature",
	parent: "Parent",
	children: "Children",
	blocked: "Blocked",
	updated: "Updated",
	created: "Created",
	branch: "Branch",
};

/** Columns whose header click writes `sort:`. */
export const SORT_FIELD: Readonly<Partial<Record<ViewColumn, SortField>>> = {
	title: "title",
	priority: "priority",
	updated: "updated",
	created: "created",
};

export interface CellContext {
	edit: (id: string, body: UpdateTicketRequest) => void;
	expanded: ReadonlySet<string>;
	toggleExpanded: (row: TableRow) => void;
}

/** Inline select; clicks stay in the cell (a row click opens the ticket). */
function InlineSelect({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: string;
	options: readonly { value: string; text: string }[];
	onChange: (value: string) => void;
}) {
	return (
		<select
			className="select select-ghost select-xs"
			aria-label={label}
			value={value}
			onClick={(e) => e.stopPropagation()}
			onChange={(e) => onChange(e.target.value)}
		>
			{options.map((o) => (
				<option key={o.value} value={o.value}>
					{o.text}
				</option>
			))}
		</select>
	);
}

const plain = (values: readonly string[]) =>
	values.map((v) => ({ value: v, text: v }));

const orDash = (value: string | null) =>
	value ?? <span className="opacity-40">—</span>;

/** The cell for one column of one row. */
export function renderCell(
	column: ViewColumn,
	row: TableRow,
	ctx: CellContext,
): ReactNode {
	const t = row.ticket;
	switch (column) {
		case "id":
			return <span className="font-mono">{t.id}</span>;
		case "title":
			return (
				<span
					className="flex items-center gap-1"
					style={{ paddingLeft: `${row.depth * 1.25}rem` }}
				>
					{t.children_total > 0 ? (
						<button
							type="button"
							className="btn btn-ghost btn-xs px-1"
							aria-label={`${ctx.expanded.has(row.key) ? "collapse" : "expand"} ${t.id}`}
							aria-expanded={ctx.expanded.has(row.key)}
							onClick={(e) => {
								e.stopPropagation();
								ctx.toggleExpanded(row);
							}}
						>
							{ctx.expanded.has(row.key) ? "▾" : "▸"}
						</button>
					) : (
						<span className="w-6" />
					)}
					{t.title}
				</span>
			);
		case "status":
			return (
				<span className="inline-flex items-center gap-1">
					<StatusChip status={t.status} />
					<InlineSelect
						label={`status of ${t.id}`}
						value={t.status}
						options={plain(TICKET_STATUSES)}
						onChange={(v) => ctx.edit(t.id, { status: v as Ticket["status"] })}
					/>
				</span>
			);
		case "type":
			return (
				<InlineSelect
					label={`type of ${t.id}`}
					value={t.type}
					options={plain(TICKET_TYPES)}
					onChange={(v) => ctx.edit(t.id, { type: v })}
				/>
			);
		case "priority":
			return (
				<InlineSelect
					label={`priority of ${t.id}`}
					value={String(t.priority)}
					options={PRIORITIES.map((p) => ({ value: String(p), text: `P${p}` }))}
					onChange={(v) => ctx.edit(t.id, { priority: Number(v) })}
				/>
			);
		case "children":
			return t.children_total > 0
				? `${t.children_closed}/${t.children_total}`
				: orDash(null);
		case "blocked":
			return t.blocked ? (
				<span className="badge badge-warning badge-sm">blocked</span>
			) : null;
		case "updated":
			return t.updated_at.slice(0, 10);
		case "created":
			return t.created_at.slice(0, 10);
		case "project":
			return t.project;
		default:
			return orDash(t[column]);
	}
}
