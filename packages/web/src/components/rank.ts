import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useApiMutation } from "../api/queries.js";

export type Placement = "before" | "after";

interface Ranked {
	id: string;
	rank: string;
}

/** Ranks are fractional-index strings: plain code-unit order, never locale order. */
export function byRank<T extends Ranked>(a: T, b: T): number {
	if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The list with `id` moved before/after `target` among its siblings (the
 * items `sameGroup` pairs with it). Siblings get placeholder ranks that sort in the new order; the
 * server's ranks replace them on refetch. Other items are untouched.
 */
export function reorder<T extends Ranked>(
	items: readonly T[],
	sameGroup: (a: T, b: T) => boolean,
	id: string,
	target: string,
	placement: Placement,
): T[] {
	const moved = items.find((s) => s.id === id);
	if (!moved || id === target) return [...items];
	const siblings = items.filter((s) => sameGroup(s, moved)).sort(byRank);
	const rest = siblings.filter((s) => s.id !== id);
	const at = rest.findIndex((s) => s.id === target);
	if (at < 0) return [...items];
	rest.splice(placement === "before" ? at : at + 1, 0, moved);
	const ranks = new Map(
		rest.map((s, i) => [s.id, `~${String(i).padStart(6, "0")}`]),
	);
	return items.map((item) => {
		const rank = ranks.get(item.id);
		return rank === undefined ? item : { ...item, rank };
	});
}

type RankRoute =
	| "rankTicket"
	| "rankFeature"
	| "rankRoadmap"
	| "rankView"
	| "rankQueueItem";

/**
 * Optimistic move: `apply`s the move to the cached list under `listKey` at
 * once, rolls it back if the server refuses (the MutationCache toasts the
 * error), and refetches on success. `params` are the route's path parameters
 * besides the item's `ref`.
 */
export function useOptimisticMove<T>(
	route: RankRoute,
	listKey: QueryKey,
	apply: (items: T[], id: string, target: string, placement: Placement) => T[],
	params: Record<string, string> = {},
) {
	const queryClient = useQueryClient();
	const mutation = useApiMutation(route, {
		onMutate: async (input: {
			params?: Record<string, string>;
			body?: { before?: string; after?: string };
		}) => {
			await queryClient.cancelQueries({ queryKey: listKey });
			const previous = queryClient.getQueryData<T[]>(listKey);
			const id = input.params?.ref;
			const body = input.body;
			if (previous && id && body) {
				const [placement, target] =
					body.before !== undefined
						? (["before", body.before] as const)
						: (["after", body.after ?? ""] as const);
				queryClient.setQueryData(
					listKey,
					apply(previous, id, target, placement),
				);
			}
			return { previous };
		},
		onError: (_err, _input, context) => {
			if (context?.previous)
				queryClient.setQueryData(listKey, context.previous);
		},
	});
	return (id: string, target: string, placement: Placement) =>
		mutation.mutate({
			params: { ...params, ref: id },
			body: placement === "before" ? { before: target } : { after: target },
		});
}

/** `useOptimisticMove` for a ranked list: reorders `id` among its `sameGroup` siblings. */
export function useOptimisticRank<T extends Ranked>(
	route: Exclude<RankRoute, "rankQueueItem">,
	listKey: QueryKey,
	sameGroup: (a: T, b: T) => boolean,
) {
	return useOptimisticMove<T>(route, listKey, (items, id, target, placement) =>
		reorder(items, sameGroup, id, target, placement),
	);
}
