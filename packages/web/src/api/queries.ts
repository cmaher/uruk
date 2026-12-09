import {
	type QueryClient,
	type QueryKey,
	useMutation,
	useQuery,
} from "@tanstack/react-query";
import { routes } from "@uruk/contract";
import { createContext, useContext } from "react";
import type { z } from "zod";
import type { ApiClient, CallInput } from "./client.js";

export type RouteName = keyof typeof routes;
type RouteOf<N extends RouteName> = (typeof routes)[N];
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
) {
	const client = useApiClient();
	return useQuery({
		queryKey: apiKey(name, input),
		queryFn: (): Promise<ResponseOf<N>> => client.call(routes[name], input),
	});
}

/** Mutation over one route; failures are toasted by the QueryClient's MutationCache. */
export function useApiMutation<N extends RouteName>(name: N) {
	const client = useApiClient();
	return useMutation({
		mutationFn: (input: CallInput<RouteOf<N>>): Promise<ResponseOf<N>> =>
			client.call(routes[name], input),
	});
}

export type ChangeKind = "ticket" | "feature" | "roadmap" | "project" | "view";

/**
 * Per change kind: `items` are refetched when their path param is one of the
 * event's IDs; `lists` are refetched on any change of that kind (they may
 * contain, count or roll up the changed items).
 */
const AFFECTS: Readonly<
	Record<ChangeKind, { items: readonly string[]; lists: readonly string[] }>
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
			const [name, input] = queryKey;
			if (typeof name !== "string") return false;
			if (lists.includes(name)) return true;
			if (!items.includes(name)) return false;
			const params = (input as { params?: Record<string, string> } | undefined)
				?.params;
			return Object.values(params ?? {}).some((value) => idSet.has(value));
		},
	});
}
