import { IDEA_STATUSES, type Idea, type IdeaStatus } from "@uruk/contract";
import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { settled, useApiMutation, useApiQuery } from "../api/queries.js";
import { AddForm } from "../components/AddForm.js";
import { Loaded } from "../components/Loaded.js";
import { ProjectSelect } from "../components/selects.js";
import { inFilter, usePlanFilter } from "../planning/project.js";
import { useToasts } from "../toast.js";
import { IdeaCard } from "./IdeaCard.js";

/** Every idea: the API lists only open ones unless asked. */
const EVERY_IDEA = { query: { status: IDEA_STATUSES.join(",") } };

/**
 * Each idea with a key that survives a move, which changes its ID: when it
 * was made, and which one it was if several share that instant (counted from
 * the oldest over the whole list, so later ideas never shift it).
 */
function keyed(ideas: readonly Idea[]): { key: string; idea: Idea }[] {
	const seen = new Map<string, number>();
	return ideas
		.toReversed()
		.map((idea) => {
			const n = seen.get(idea.created_at) ?? 0;
			seen.set(idea.created_at, n + 1);
			return { key: `${idea.created_at} ${n}`, idea };
		})
		.reverse();
}

/**
 * `/ideas`: one field to jot an idea down, then the ideas, newest first (the
 * API's order). The project filter and `?status=` (absent = open) are in the URL.
 */
export function IdeasPage() {
	const [filter, setFilter] = usePlanFilter();
	const [params, setParams] = useSearchParams();
	const asked = params.get("status");
	const status = IDEA_STATUSES.find((s) => s === asked) ?? "open";
	const ideas = useApiQuery("listIdeas", EVERY_IDEA);
	const toasts = useToasts();
	const place = filter ?? "General";
	const create = useApiMutation("createIdea", {
		onSuccess: (idea) =>
			toasts.info(`added ${idea.id} to ${idea.project ?? "General"}`),
	});
	// Ideas being edited stay listed when a move, drop or promotion (maybe
	// another client's) takes them out of the filter, so the draft survives.
	const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
	const onEditing = useCallback((key: string, on: boolean) => {
		setEditing((keys) => {
			if (keys.has(key) === on) return keys;
			const next = new Set(keys);
			if (on) next.add(key);
			else next.delete(key);
			return next;
		});
	}, []);
	const setStatus = (next: IdeaStatus) =>
		setParams((prev) => {
			const params = new URLSearchParams(prev);
			if (next === "open") params.delete("status");
			else params.set("status", next);
			return params;
		});
	return (
		<section className="max-w-4xl space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<h1 className="text-lg font-semibold">Ideas</h1>
				<ProjectSelect
					label="filter by project"
					className="select-sm w-44"
					allLabel="All"
					value={filter}
					onChange={setFilter}
				/>
				<fieldset className="join" aria-label="status">
					{IDEA_STATUSES.map((s) => (
						<button
							key={s}
							type="button"
							className={`btn join-item btn-sm capitalize ${s === status ? "btn-active" : ""}`}
							aria-pressed={s === status}
							onClick={() => setStatus(s)}
						>
							{s}
						</button>
					))}
				</fieldset>
			</div>
			<div className="flex items-center gap-2">
				<AddForm
					className="flex-1"
					label={`New idea in ${place}`}
					onAdd={(title) =>
						settled(
							create.mutateAsync({ body: { title, project: filter ?? null } }),
						)
					}
				/>
				<span className="text-xs opacity-70">
					adds to <b>{place}</b>
				</span>
			</div>
			<Loaded query={ideas} keep>
				{(all) => {
					const matching = new Set(
						inFilter(all, filter).filter((i) => i.status === status),
					);
					const shown = keyed(all).filter(
						({ key, idea }) => matching.has(idea) || editing.has(key),
					);
					if (shown.length === 0) {
						return (
							<p className="text-sm opacity-50">No {status} ideas here.</p>
						);
					}
					return (
						<ul aria-label={`${status} ideas`}>
							{shown.map(({ key, idea }) => (
								<li
									key={key}
									className="border-b border-base-300 py-2 last:border-0"
								>
									<ListedIdea itemKey={key} idea={idea} onEditing={onEditing} />
								</li>
							))}
						</ul>
					);
				}}
			</Loaded>
		</section>
	);
}

function ListedIdea({
	itemKey,
	idea,
	onEditing,
}: {
	itemKey: string;
	idea: Idea;
	onEditing: (key: string, editing: boolean) => void;
}) {
	const report = useCallback(
		(editing: boolean) => onEditing(itemKey, editing),
		[itemKey, onEditing],
	);
	return <IdeaCard idea={idea} onEditing={report} />;
}
