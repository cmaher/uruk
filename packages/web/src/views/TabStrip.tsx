import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { NavLink, useMatch, useNavigate } from "react-router";
import {
	apiKey,
	type ResponseOf,
	settled,
	useApiMutation,
	useApiQuery,
} from "../api/queries.js";
import { Modal } from "../components/Modal.js";
import { closeMenu } from "../components/menu.js";
import { byRank, useOptimisticRank } from "../components/rank.js";
import { useTabSelector } from "../shortcuts/tabs.js";
import { NameDialog } from "./NameDialog.js";
import { isModified, useWorkingStates, useWorkingStore } from "./working.js";

export type View = ResponseOf<"getView">;

/** A new tab's query until you change it. */
export const NEW_VIEW_QUERY = "status:open,in_progress";

type Dialog =
	| { kind: "new" }
	| { kind: "rename"; view: View }
	| { kind: "delete"; view: View };

/** The current `/v/:ref` view (by ID or name) among `views`. */
export function useCurrentView(views: readonly View[] | undefined) {
	const ref = useMatch("/v/:viewId")?.params.viewId;
	return views?.find((v) => v.id === ref || v.name === ref);
}

/**
 * Saved views as header tabs, by rank: drag a tab onto another to reorder,
 * `+` for a new view, the active tab's menu to rename or delete it, `1`–`9`
 * to switch. A dot marks a tab whose working state differs from its save.
 */
export function TabStrip() {
	const views = useApiQuery("listViews");
	const states = useWorkingStates();
	const store = useWorkingStore();
	const navigate = useNavigate();
	const sorted = [...(views.data ?? [])].sort(byRank);
	const current = useCurrentView(views.data);
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const [dragging, setDragging] = useState<string | null>(null);
	const rank = useOptimisticRank<View>(
		"rankView",
		apiKey("listViews"),
		() => true,
	);
	const create = useApiMutation("createView");
	const update = useApiMutation("updateView");
	const remove = useApiMutation("deleteView");
	const queryClient = useQueryClient();

	/**
	 * Leaves the view before deleting it, so its page (and its `getView`
	 * query) is gone before the delete invalidates views: no refetch of a
	 * deleted view, no not_found toast. The tab disappears at once and comes
	 * back if the delete fails.
	 */
	const deleteView = async (view: View) => {
		const listKey = apiKey("listViews");
		await queryClient.cancelQueries({ queryKey: listKey });
		queryClient.setQueryData<View[]>(listKey, (old) =>
			old?.filter((v) => v.id !== view.id),
		);
		const next = sortedRef.current.find((v) => v.id !== view.id);
		await navigate(next ? `/v/${next.id}` : "/", { replace: true });
		queryClient.removeQueries({
			predicate: ({ queryKey, state }) =>
				queryKey[0] === "getView" &&
				(state.data as View | undefined)?.id === view.id,
		});
		remove.mutate(
			{ params: { ref: view.id } },
			{
				onSuccess: () => store.clear(view.id),
				onError: () =>
					void queryClient.invalidateQueries({ queryKey: listKey }),
			},
		);
	};

	const sortedRef = useRef(sorted);
	sortedRef.current = sorted;
	const select = useCallback(
		(n: number) => {
			const view = sortedRef.current[n - 1];
			if (view) void navigate(`/v/${view.id}`);
		},
		[navigate],
	);
	useTabSelector(select);

	return (
		<div
			role="tablist"
			className="tabs tabs-box tabs-sm flex-1 flex-nowrap overflow-x-auto"
		>
			{sorted.map((view, i) => {
				const working = states.get(view.id);
				const modified = working !== undefined && isModified(view, working);
				return (
					<NavLink
						key={view.id}
						to={`/v/${view.id}`}
						role="tab"
						className={`tab gap-1 whitespace-nowrap ${view.id === current?.id ? "tab-active" : ""} ${dragging === view.id ? "opacity-40" : ""}`}
						aria-selected={view.id === current?.id}
						data-id={view.id}
						title={i < 9 ? `${view.query} (${i + 1})` : view.query}
						draggable
						onDragStart={(e) => {
							setDragging(view.id);
							e.dataTransfer.effectAllowed = "move";
							e.dataTransfer.setData("text/plain", view.id);
						}}
						onDragEnd={() => setDragging(null)}
						onDragOver={(e) => e.preventDefault()}
						onDrop={(e) => {
							e.preventDefault();
							const id = e.dataTransfer.getData("text/plain") || dragging;
							setDragging(null);
							const from = sorted.findIndex((v) => v.id === id);
							if (!id || from < 0 || id === view.id) return;
							rank(id, view.id, from > i ? "before" : "after");
						}}
					>
						{view.name}
						{modified && (
							<span
								className="status status-warning"
								role="img"
								aria-label="modified"
							/>
						)}
					</NavLink>
				);
			})}
			{current && (
				<details className="dropdown">
					<summary className="tab px-1" aria-label="view menu">
						⋯
					</summary>
					<ul className="dropdown-content menu z-20 w-36 rounded-box bg-base-200 p-1 shadow">
						<li>
							<button
								type="button"
								onClick={(e) => {
									closeMenu(e.currentTarget);
									setDialog({ kind: "rename", view: current });
								}}
							>
								Rename…
							</button>
						</li>
						<li>
							<button
								type="button"
								onClick={(e) => {
									closeMenu(e.currentTarget);
									setDialog({ kind: "delete", view: current });
								}}
							>
								Delete…
							</button>
						</li>
					</ul>
				</details>
			)}
			<button
				type="button"
				className="tab px-2"
				aria-label="new view"
				title="New view"
				onClick={() => setDialog({ kind: "new" })}
			>
				+
			</button>
			{dialog?.kind === "new" && (
				<NameDialog
					title="New view"
					submitLabel="Create"
					onClose={() => setDialog(null)}
					onSubmit={(name) =>
						settled(
							create
								.mutateAsync({ body: { name, query: NEW_VIEW_QUERY } })
								.then((view) => navigate(`/v/${view.id}`)),
						)
					}
				/>
			)}
			{dialog?.kind === "rename" && (
				<NameDialog
					title={`Rename ${dialog.view.name}`}
					initial={dialog.view.name}
					submitLabel="Rename"
					onClose={() => setDialog(null)}
					onSubmit={(name) =>
						settled(
							update.mutateAsync({
								params: { ref: dialog.view.id },
								body: { name },
							}),
						)
					}
				/>
			)}
			{dialog?.kind === "delete" && (
				<Modal
					title={`Delete view ${dialog.view.name}?`}
					onClose={() => setDialog(null)}
					actions={
						<button
							type="button"
							className="btn btn-error"
							onClick={() => {
								const { view } = dialog;
								setDialog(null);
								void deleteView(view);
							}}
						>
							Delete
						</button>
					}
				>
					<p>Tickets are not affected; only the saved query and columns go.</p>
				</Modal>
			)}
		</div>
	);
}
