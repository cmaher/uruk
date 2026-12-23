import { useQueryClient } from "@tanstack/react-query";
import type { Feature, Roadmap } from "@uruk/contract";
import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { apiKey, useApiMutation } from "../api/queries.js";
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
			setParams((prev) => {
				const params = new URLSearchParams(prev);
				params.delete("project");
				params.delete("general");
				if (next === null) params.set("general", "true");
				else if (next !== undefined) params.set("project", next);
				return params;
			}),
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
export function useMoveItem(
	route: "updateFeature" | "updateRoadmap" | "updateIdea",
) {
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

/**
 * For a page at `<base>/<ref>`: once the item loads under another ID (`ref` is
 * retired, or the item just moved) the URL becomes `<base>/<current>`, with
 * the item already cached there so nothing unmounts. Returns a React key that
 * stays the same across moves of one item and differs between items, so a
 * draft follows its item and only its item.
 */
export function useItemPage(
	route: "getFeature" | "getIdea",
	base: string,
	ref: string,
	item: { id: string } | undefined,
): string | undefined {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	useEffect(() => {
		if (!item || item.id === ref) return;
		queryClient.setQueryData(apiKey(route, { params: { ref: item.id } }), item);
		void navigate(`${base}/${item.id}`, { replace: true });
	}, [route, base, item, ref, navigate, queryClient]);
	// Every ID this item had while the page showed it.
	const ids = useRef<string[]>([]);
	if (!item) return undefined;
	const same = ids.current.includes(ref) || ids.current.includes(item.id);
	if (!same) ids.current = [item.id];
	else if (!ids.current.includes(item.id)) ids.current.push(item.id);
	return ids.current[0];
}
