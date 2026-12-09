import {
	type QueryClient,
	type QueryKey,
	type UseMutationOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { routes } from "@uruk/contract";
import { createContext, useContext } from "react";
import type { z } from "zod";
import type { ApiClient, CallInput } from "./client.js";

export type RouteName = keyof typeof routes;
export type RouteOf<N extends RouteName> = (typeof routes)[N];
export type ResponseOf<N extends RouteName> = z.output<RouteOf<N>["response"]>;

export const ApiClientContext = createContext<ApiClient | null>(null);

export function useApiClient(): ApiClient {
	const client = useContext(ApiClientContext);
	if (!client) throw new Error("useApiClient outside ApiClientContext");
	return client;
}

/** Query key per route and input: `[routeName, input]`. Live updates match on both. */
export function apiKey<N extends RouteName>(
	name: N,
	input: CallInput<RouteOf<N>> = {},
): QueryKey {
	return [name, input];
}

export function useApiQuery<N extends RouteName>(
	name: N,
	input: CallInput<RouteOf<N>> = {},
	options: { enabled?: boolean } = {},
) {
	const client = useApiClient();
	return useQuery({
		...options,
		queryKey: apiKey(name, input),
		queryFn: ({ signal }): Promise<ResponseOf<N>> =>
			client.call(routes[name], input, { signal }),
	});
}

export type ApiMutationOptions<N extends RouteName, TContext = unknown> = Omit<
	UseMutationOptions<ResponseOf<N>, unknown, CallInput<RouteOf<N>>, TContext>,
	"mutationFn"
>;

/**
 * Mutation over one route. On success it first invalidates what the route
 * touched (as a live event would), then runs the caller's `onSuccess`. The
 * other options (`onMutate`/`onError`/`onSettled` for optimistic edits) pass
 * through. Failures are toasted by the QueryClient's MutationCache.
 */
export function useApiMutation<N extends RouteName, TContext = unknown>(
	name: N,
	options: ApiMutationOptions<N, TContext> = {},
) {
	const client = useApiClient();
	const queryClient = useQueryClient();
	return useMutation({
		...options,
		mutationFn: (input: CallInput<RouteOf<N>>): Promise<ResponseOf<N>> =>
			client.call(routes[name], input),
		onSuccess: async (data, input, ...rest) => {
			await invalidateForMutation(queryClient, name, input, data);
			await options.onSuccess?.(data, input, ...rest);
		},
	});
}

/** Route names the views tickets will add; listed so cache rules can name them now. */
/**
 * Whether a `mutateAsync` succeeded, never rejecting (the MutationCache has
 * already toasted the error). Editors keep their draft open until this says true.
 */
export function settled(pending: Promise<unknown>): Promise<boolean> {
	return pending.then(
		() => true,
		() => false,
	);
}

/** Route names the views tickets will add; listed so cache rules can name them now. */
export type PlannedRouteName =
	| "listViews"
	| "getView"
	| "createView"
	| "updateView"
	| "deleteView"
	| "rankView";
export type CacheRouteName = RouteName | PlannedRouteName;

export type ChangeKind = "ticket" | "feature" | "roadmap" | "project" | "view";

/**
 * Per change kind: `items` are refetched when their path param is one of the
 * event's IDs; `lists` are refetched on any change of that kind (they may
 * contain, count or roll up the changed items).
 */
const AFFECTS: Readonly<
	Record<
		ChangeKind,
		{ items: readonly CacheRouteName[]; lists: readonly CacheRouteName[] }
	>
> = {
	ticket: {
		items: ["getTicket", "listActivities", "readyTickets"],
		lists: [
			"listTickets",
			"listFeatures",
			"getFeature",
			"listRoadmaps",
			"getRoadmap",
		],
	},
	feature: {
		items: ["getFeature"],
		lists: ["listFeatures", "listRoadmaps", "getRoadmap"],
	},
	roadmap: {
		items: ["getRoadmap"],
		lists: ["listRoadmaps", "listFeatures"],
	},
	project: {
		items: ["getProject", "listRepos"],
		lists: ["listProjects", "resolveCwd"],
	},
	view: { items: ["getView"], lists: ["listViews"] },
};

/**
 * What each mutating route changes; an unlisted mutation invalidates
 * everything (e.g. `renameProject`, which re-keys every ticket ID).
 */
const MUTATION_KIND: Readonly<Partial<Record<CacheRouteName, ChangeKind>>> = {
	createProject: "project",
	updateProject: "project",
	createRepo: "project",
	deleteRepo: "project",
	createTicket: "ticket",
	updateTicket: "ticket",
	moveTicket: "ticket",
	rankTicket: "ticket",
	setMeta: "ticket",
	deleteMeta: "ticket",
	addActivity: "ticket",
	addBlock: "ticket",
	removeBlock: "ticket",
	addLink: "ticket",
	removeLink: "ticket",
	createFeature: "feature",
	updateFeature: "feature",
	rankFeature: "feature",
	createRoadmap: "roadmap",
	updateRoadmap: "roadmap",
	rankRoadmap: "roadmap",
	createView: "view",
	updateView: "view",
	deleteView: "view",
	rankView: "view",
};

/** Invalidates what a successful mutation touched: its path params plus the returned item's ID. */
export function invalidateForMutation(
	queryClient: QueryClient,
	name: CacheRouteName,
	input: { params?: Record<string, string> },
	data: unknown,
): Promise<void> {
	const kind = MUTATION_KIND[name];
	if (!kind) return queryClient.invalidateQueries();
	const ids = Object.values(input.params ?? {});
	if (typeof data === "object" && data !== null) {
		if ("id" in data && typeof data.id === "string") ids.push(data.id);
		if ("key" in data && typeof data.key === "string") ids.push(data.key);
	}
	return invalidateForChange(queryClient, kind, ids);
}

/** Invalidates the queries a change event touches. */
export function invalidateForChange(
	queryClient: QueryClient,
	kind: ChangeKind,
	ids: readonly string[],
): Promise<void> {
	const { items, lists } = AFFECTS[kind];
	const idSet = new Set(ids);
	return queryClient.invalidateQueries({
		predicate: ({ queryKey }) => {
			const [name, input] = queryKey as [CacheRouteName, unknown];
			if (lists.includes(name)) return true;
			if (!items.includes(name)) return false;
			const params = (input as { params?: Record<string, string> } | undefined)
				?.params;
			return Object.values(params ?? {}).some((value) => idSet.has(value));
		},
	});
}
