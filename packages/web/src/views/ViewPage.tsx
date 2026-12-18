import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { settled, useApiMutation, useApiQuery } from "../api/queries.js";
import { Loaded, useParam } from "../components/Loaded.js";
import { byRank } from "../components/rank.js";
import { QueryBar } from "../query/QueryBar.js";
import { TicketTable } from "../table/TicketTable.js";
import { NameDialog } from "./NameDialog.js";
import type { View } from "./TabStrip.js";
import {
	isModified,
	savedWorking,
	setWorking,
	useWorkingStates,
	useWorkingStore,
} from "./working.js";

/** `/`: the first view by rank. */
export function HomeRedirect() {
	const views = useApiQuery("listViews");
	return (
		<Loaded query={views}>
			{(data) => {
				const first = [...data].sort(byRank)[0];
				return first ? (
					<Navigate to={`/v/${first.id}`} replace />
				) : (
					<p className="opacity-70">
						No saved views yet: create one with <kbd className="kbd">+</kbd> in
						the tab strip.
					</p>
				);
			}}
		</Loaded>
	);
}

/** `/v/:viewId` (ID or name). */
export function ViewPage() {
	const ref = useParam("viewId");
	const view = useApiQuery("getView", { params: { ref } });
	return (
		<Loaded query={view}>{(v) => <ViewEditor key={v.id} view={v} />}</Loaded>
	);
}

/**
 * The tab's working query and columns over its saved view: Save writes them
 * back (a failure keeps them, and the error is toasted), Save as… creates a
 * new view from them, Revert drops them.
 */
function ViewEditor({ view }: { view: View }) {
	const store = useWorkingStore();
	const working = useWorkingStates().get(view.id) ?? savedWorking(view);
	const modified = isModified(view, working);
	const navigate = useNavigate();
	const save = useApiMutation("updateView");
	const create = useApiMutation("createView");
	const [savingAs, setSavingAs] = useState(false);

	const saveWorking = () =>
		save.mutate(
			{
				params: { ref: view.id },
				body: { query: working.query, columns: [...working.columns] },
			},
			{ onSuccess: () => store.clear(view.id) },
		);

	return (
		<section className="space-y-2">
			<div className="flex flex-wrap items-center gap-2">
				<div className="min-w-0 flex-1">
					<QueryBar
						value={working.query}
						onChange={(query) => setWorking(store, view, { ...working, query })}
					/>
				</div>
				{modified && (
					<span className="badge badge-warning badge-sm">modified</span>
				)}
				<button
					type="button"
					className="btn btn-primary btn-sm"
					disabled={!modified || save.isPending}
					onClick={saveWorking}
				>
					Save
				</button>
				<button
					type="button"
					className="btn btn-sm"
					onClick={() => setSavingAs(true)}
				>
					Save as…
				</button>
				<button
					type="button"
					className="btn btn-ghost btn-sm"
					disabled={!modified}
					onClick={() => store.clear(view.id)}
				>
					Revert
				</button>
			</div>
			<TicketTable
				query={working.query}
				columns={working.columns}
				onQueryChange={(query) =>
					setWorking(store, view, { ...working, query })
				}
				onColumnsChange={(columns) =>
					setWorking(store, view, { ...working, columns })
				}
			/>
			{savingAs && (
				<NameDialog
					title="Save as a new view"
					initial={`${view.name} copy`}
					submitLabel="Save"
					onClose={() => setSavingAs(false)}
					onSubmit={(name) =>
						settled(
							create
								.mutateAsync({
									body: {
										name,
										query: working.query,
										columns: [...working.columns],
									},
								})
								.then((created) => {
									// The edits now live in the new view; this one goes back to its save.
									store.clear(view.id);
									return navigate(`/v/${created.id}`);
								}),
						)
					}
				/>
			)}
		</section>
	);
}
