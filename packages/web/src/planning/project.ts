import type { Feature, Roadmap } from "@uruk/contract";
import { useSearchParams } from "react-router";
import { useApiMutation } from "../api/queries.js";
import { byRank } from "../components/rank.js";
import { useToasts } from "../toast.js";

/** A project key, `null` for General, `undefined` for All. */
export type PlanFilter = string | null | undefined;

/** The page's filter, kept in the URL: `?project=<key>`, `?general=true`, or neither for All. */
export function usePlanFilter(): [PlanFilter, (next: PlanFilter) => void] {
	const [params, setParams] = useSearchParams();
	const project = params.get("project")?.toLowerCase();
	const general = params.get("general") === "true" ? null : undefined;
	return [
		project || general,
		(next) =>
			setParams(
				next === undefined
					? {}
					: next === null
						? { general: "true" }
						: { project: next },
			),
	];
}

export function inFilter<T extends { project: string | null }>(
	items: readonly T[],
	filter: PlanFilter,
): T[] {
	return items.filter((i) => filter === undefined || i.project === filter);
}

/**
 * Roadmaps that hold shown items but are not shown themselves, so the page
 * can still list those items. One missing from `all` (its ID just changed)
 * has no title.
 */
export function hiddenParents(
	all: readonly Roadmap[],
	roadmaps: readonly Roadmap[],
	features: readonly Feature[],
): { id: string; title?: string }[] {
	const shown = new Set(roadmaps.map((r) => r.id));
	const hidden = new Set<string>();
	for (const ref of [
		...roadmaps.map((r) => r.parent),
		...features.map((f) => f.roadmap),
	]) {
		if (ref !== null && !shown.has(ref)) hidden.add(ref);
	}
	const known = all.filter((r) => hidden.delete(r.id)).sort(byRank);
	return [...known, ...[...hidden].map((id) => ({ id }))];
}

/** Moves an item to a project (`null`: General; `undefined` stays put) and toasts the ID it got there. */
export function useMoveItem(route: "updateFeature" | "updateRoadmap") {
	const toasts = useToasts();
	const move = useApiMutation(route, {
		// Not on `mutate`: the moved row unmounts before that would run.
		onSuccess: (item, input) => {
			const from = input.params?.ref;
			if (from !== item.id) toasts.info(`${from} is now ${item.id}`);
		},
	});
	return {
		pending: move.isPending,
		move: (ref: string, project: PlanFilter) =>
			move.mutate({ params: { ref }, body: { project } }),
	};
}
