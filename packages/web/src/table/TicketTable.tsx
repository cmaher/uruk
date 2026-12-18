import {
	keepPreviousData,
	useInfiniteQuery,
	useQueries,
} from "@tanstack/react-query";
import {
	type ColumnDef,
	type RowSelectionState,
	rowSelectionFeature,
	tableFeatures,
	useTable,
} from "@tanstack/react-table";
import {
	MAX_TICKET_PAGE,
	routes,
	type Ticket,
	VIEW_COLUMNS,
} from "@uruk/contract";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { apiKey, useApiClient } from "../api/queries.js";
import { closeMenu } from "../components/menu.js";
import { useRowNavigator } from "../shortcuts/rows.js";
import {
	nextSort,
	sortOf,
	toggleColumn,
	type ViewColumn,
} from "../views/working.js";
import { BulkBar } from "./BulkBar.js";
import type { TicketPage } from "./cache.js";
import { useInlineEdit } from "./cache.js";
import {
	type CellContext,
	COLUMN_LABELS,
	renderCell,
	SORT_FIELD,
	type TableRow,
} from "./columns.js";

const features = tableFeatures({ rowSelectionFeature });
type Features = typeof features;

export const PAGE_SIZE = 100;

/** Stable per result set (TanStack Query shares structure), so rows rebuild only on new data. */
const dataOf = (results: readonly { data?: TicketPage }[]) =>
	results.map((r) => r.data);

/** Children of an expanded epic: every status, one page (epics stay small). */
const childrenInput = (id: string) => ({
	query: { q: `parent:${id} status:all`, limit: MAX_TICKET_PAGE },
});

/** Pages, then expanded children right under their parent (recursively). */
function flatten(
	tickets: readonly Ticket[],
	expanded: ReadonlyMap<string, string>,
	children: ReadonlyMap<string, readonly Ticket[]>,
): TableRow[] {
	const rows: TableRow[] = [];
	const add = (ticket: Ticket, depth: number, prefix: string) => {
		const key = prefix ? `${prefix}/${ticket.id}` : ticket.id;
		rows.push({ ticket, depth, key });
		if (!expanded.has(key)) return;
		for (const child of children.get(ticket.id) ?? []) {
			add(child, depth + 1, key);
		}
	};
	for (const t of tickets) add(t, 0, "");
	return rows;
}

function ColumnPicker({
	columns,
	onChange,
}: {
	columns: readonly ViewColumn[];
	onChange: (columns: ViewColumn[]) => void;
}) {
	return (
		<details className="dropdown dropdown-end">
			<summary className="btn btn-ghost btn-xs">Columns</summary>
			<ul className="dropdown-content menu z-20 w-44 rounded-box bg-base-200 p-1 shadow">
				{VIEW_COLUMNS.map((c) => (
					<li key={c}>
						<label className="flex gap-2">
							<input
								type="checkbox"
								className="checkbox checkbox-xs"
								checked={columns.includes(c)}
								disabled={columns.length === 1 && columns.includes(c)}
								onChange={(e) => {
									closeMenu(e.currentTarget);
									onChange(toggleColumn(columns, c));
								}}
							/>
							{COLUMN_LABELS[c]}
						</label>
					</li>
				))}
			</ul>
		</details>
	);
}

/**
 * The query's tickets in pages of `pageSize` ("Load more" until `total`),
 * with the chosen columns. Header clicks write `sort:` into the query;
 * epics expand their children lazily; status/priority/type edit inline;
 * selected rows get bulk actions; `j`/`k`/Enter move and open; a row click
 * opens the ticket.
 */
export function TicketTable({
	query,
	columns,
	onQueryChange,
	onColumnsChange,
	pageSize = PAGE_SIZE,
}: {
	query: string;
	columns: readonly ViewColumn[];
	onQueryChange: (query: string) => void;
	onColumnsChange: (columns: ViewColumn[]) => void;
	pageSize?: number;
}) {
	const client = useApiClient();
	const navigate = useNavigate();
	const edit = useInlineEdit();
	const input = { query: { q: query, limit: pageSize } };
	const pages = useInfiniteQuery({
		queryKey: [...apiKey("queryTickets", input), "pages"],
		queryFn: ({ pageParam, signal }): Promise<TicketPage> =>
			client.call(
				routes.queryTickets,
				{ query: { ...input.query, offset: pageParam } },
				{ signal },
			),
		initialPageParam: 0,
		// A new query keeps the old rows (dimmed, with a spinner) until it lands.
		placeholderData: keepPreviousData,
		getNextPageParam: (last, all) => {
			const loaded = all.reduce((n, p) => n + p.tickets.length, 0);
			return loaded < last.total && last.tickets.length > 0
				? loaded
				: undefined;
		},
	});

	// Row key → ticket ID for expanded epics.
	const [expanded, setExpanded] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	const childIds = [...new Set(expanded.values())];
	const childPages = useQueries({
		queries: childIds.map((id) => ({
			queryKey: apiKey("queryTickets", childrenInput(id)),
			queryFn: ({ signal }: { signal: AbortSignal }): Promise<TicketPage> =>
				client.call(routes.queryTickets, childrenInput(id), { signal }),
		})),
		combine: dataOf,
	});

	const total = pages.data?.pages.at(-1)?.total ?? 0;
	const loaded = useMemo(
		() => pages.data?.pages.flatMap((p) => p.tickets) ?? [],
		[pages.data],
	);
	const data = useMemo(() => {
		// Same order as childIds (both come from `expanded`).
		const ids = [...new Set(expanded.values())];
		const children = new Map(
			ids.map((id, i) => [id, childPages[i]?.tickets ?? []]),
		);
		return flatten(loaded, expanded, children);
	}, [loaded, expanded, childPages]);

	const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
	const [cursor, setCursor] = useState(-1);
	// A different query is a different list: drop selection and cursor.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset on query change only
	useEffect(() => {
		setRowSelection({});
		setCursor(-1);
	}, [query]);

	const toggleExpanded = useCallback((row: TableRow) => {
		setExpanded((prev) => {
			const next = new Map(prev);
			if (next.has(row.key)) next.delete(row.key);
			else next.set(row.key, row.ticket.id);
			return next;
		});
	}, []);
	const ctx: CellContext = {
		edit,
		expanded: new Set(expanded.keys()),
		toggleExpanded,
	};
	const ctxRef = useRef(ctx);
	ctxRef.current = ctx;

	const columnDefs = useMemo<ColumnDef<Features, TableRow>[]>(
		() => [
			{
				id: "select",
				header: ({ table }) => (
					<input
						type="checkbox"
						className="checkbox checkbox-xs"
						aria-label="select all"
						checked={table.getIsAllRowsSelected()}
						onChange={table.getToggleAllRowsSelectedHandler()}
					/>
				),
				cell: ({ row }) => (
					<input
						type="checkbox"
						className="checkbox checkbox-xs"
						aria-label={`select ${row.original.ticket.id}`}
						checked={row.getIsSelected()}
						onClick={(e) => e.stopPropagation()}
						onChange={row.getToggleSelectedHandler()}
					/>
				),
			},
			...columns.map(
				(c): ColumnDef<Features, TableRow> => ({
					id: c,
					header: COLUMN_LABELS[c],
					cell: ({ row }) => renderCell(c, row.original, ctxRef.current),
				}),
			),
		],
		[columns],
	);

	const table = useTable({
		features,
		columns: columnDefs,
		data,
		getRowId: (row) => row.key,
		state: { rowSelection },
		onRowSelectionChange: setRowSelection,
	});
	const rows = table.getRowModel().rows;
	const selectedIds = [
		...new Set(
			rows.filter((r) => r.getIsSelected()).map((r) => r.original.ticket.id),
		),
	];

	const rowsRef = useRef(rows);
	rowsRef.current = rows;
	const cursorRef = useRef(cursor);
	cursorRef.current = cursor;
	const nav = useMemo(
		() => ({
			move: (delta: number) => {
				// A control focused by an earlier click (sort button, tab,
				// checkbox) would take the next Enter; moving the cursor hands
				// the keyboard to the table, so Enter opens the row.
				const focused = document.activeElement;
				if (focused instanceof HTMLElement && focused !== document.body) {
					focused.blur();
				}
				setCursor((c) =>
					Math.max(0, Math.min(rowsRef.current.length - 1, c + delta)),
				);
			},
			open: () => {
				const row = rowsRef.current[cursorRef.current];
				if (row) void navigate(`/t/${row.original.ticket.id}`);
			},
		}),
		[navigate],
	);
	useRowNavigator(nav);
	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll each time the cursor moves
	useEffect(() => {
		document
			.querySelector("[data-cursor='true']")
			?.scrollIntoView?.({ block: "nearest" });
	}, [cursor]);

	const sort = sortOf(query);
	return (
		<div className="space-y-2">
			<div className="flex items-center gap-2">
				{selectedIds.length > 0 && (
					<BulkBar ids={selectedIds} onDone={() => setRowSelection({})} />
				)}
				{(pages.isPending || pages.isPlaceholderData) && (
					<span
						className="loading loading-spinner loading-xs ml-auto"
						role="status"
						aria-label="loading"
					/>
				)}
				<span
					className={`text-xs opacity-60 ${pages.isPending || pages.isPlaceholderData ? "" : "ml-auto"}`}
					data-testid="count"
				>
					{pages.isPending ? "Loading…" : `${loaded.length} of ${total}`}
				</span>
				<ColumnPicker columns={columns} onChange={onColumnsChange} />
			</div>
			<div className="overflow-x-auto">
				<table
					className={`table table-sm ${pages.isPlaceholderData ? "opacity-60" : ""}`}
					aria-busy={pages.isPlaceholderData}
				>
					<thead>
						{table.getHeaderGroups().map((group) => (
							<tr key={group.id}>
								{group.headers.map((header) => {
									const field = SORT_FIELD[header.column.id as ViewColumn];
									const dir =
										field && sort?.field === field
											? sort.desc
												? "descending"
												: "ascending"
											: undefined;
									return (
										<th key={header.id} aria-sort={dir}>
											{field ? (
												<button
													type="button"
													className="btn btn-ghost btn-xs"
													onClick={() => onQueryChange(nextSort(query, field))}
												>
													<table.FlexRender header={header} />
													{dir === "ascending" && " ▲"}
													{dir === "descending" && " ▼"}
												</button>
											) : (
												<table.FlexRender header={header} />
											)}
										</th>
									);
								})}
							</tr>
						))}
					</thead>
					<tbody>
						{rows.map((row, i) => (
							<tr
								key={row.id}
								data-cursor={i === cursor}
								className={`cursor-pointer hover:bg-base-200 ${i === cursor ? "bg-base-300" : ""}`}
								onClick={() => void navigate(`/t/${row.original.ticket.id}`)}
							>
								{row.getAllCells().map((cell) => (
									<td key={cell.id}>
										<table.FlexRender cell={cell} />
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{pages.hasNextPage && (
				<button
					type="button"
					className="btn btn-sm"
					disabled={pages.isFetchingNextPage}
					onClick={() => void pages.fetchNextPage()}
				>
					Load more
				</button>
			)}
		</div>
	);
}
