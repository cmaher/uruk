import {
	type QueryClient,
	type QueryKey,
	type UseMutationOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { type CallInput, type ChangeKind, routes } from "@uruk/contract";
import { createContext, useContext } from "react";
import type { z } from "zod";
import type { ApiClient } from "./client.js";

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

/** Change kinds that touch particular routes; `reset` touches everything. */
type TargetedKind = Exclude<ChangeKind, "reset">;

/**
 * Per change kind: `items` are refetched when their path param is one of the
 * event's IDs; `lists` are refetched on any change of that kind (they may
 * contain, count or roll up the changed items).
 */
const AFFECTS: Readonly<
	Record<
		TargetedKind,
		{ items: readonly RouteName[]; lists: readonly RouteName[] }
	>
> = {
	ticket: {
		items: ["getTicket", "listActivities", "readyTickets"],
		lists: [
			"listTickets",
			"queryTickets",
			"listFeatures",
			"getFeature",
			"listRoadmaps",
			"getRoadmap",
			"listStreams",
			"listQueues",
			"listQueueItems",
			"queueNext",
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
	idea: { items: ["getIdea"], lists: ["listIdeas"] },
	view: { items: ["getView"], lists: ["listViews"] },
	queue: {
		items: [],
		lists: ["listQueues", "listQueueItems", "queueNext"],
	},
	settings: { items: [], lists: ["getSettings"] },
};

/**
 * What each mutating route changes; an unlisted mutation invalidates
 * everything (e.g. `renameProject`, which re-keys every ticket ID, or
 * `promoteIdea`, which also creates a feature or roadmap).
 */
const MUTATION_KIND: Readonly<Partial<Record<RouteName, TargetedKind>>> = {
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
	createIdea: "idea",
	updateIdea: "idea",
	dropIdea: "idea",
	restoreIdea: "idea",
	createView: "view",
	updateView: "view",
	deleteView: "view",
	rankView: "view",
	addQueueItems: "queue",
	removeQueueItem: "queue",
	rankQueueItem: "queue",
	updateSettings: "settings",
};

/** Routes whose `project` field moves the item, re-keying it wherever its ID shows. */
const MOVES: readonly RouteName[] = [
	"updateFeature",
	"updateRoadmap",
	"updateIdea",
];

/** Invalidates what a successful mutation touched: its path params plus the returned item's ID. */
export function invalidateForMutation(
	queryClient: QueryClient,
	name: RouteName,
	input: { params?: Record<string, string>; body?: unknown },
	data: unknown,
): Promise<void> {
	const kind = MUTATION_KIND[name];
	const body = input.body as { project?: unknown } | undefined;
	const moved = MOVES.includes(name) && body?.project !== undefined;
	if (!kind || moved) return invalidateForChange(queryClient, "reset", []);
	const ids = Object.values(input.params ?? {});
	if (typeof data === "object" && data !== null) {
		if ("id" in data && typeof data.id === "string") ids.push(data.id);
		if ("key" in data && typeof data.key === "string") ids.push(data.key);
	}
	return invalidateForChange(queryClient, kind, ids);
}

/** A refetch already running answers the new change too; aborting it per event starves busy lists. */
const KEEP_IN_FLIGHT = { cancelRefetch: false } as const;

/** Routes cached per project key (`params.key`). */
const PROJECT_ITEMS: readonly RouteName[] = [
	...AFFECTS.project.items,
	"projectDeletion",
];

/**
 * Refetches the project list, then drops the per-project queries of keys it
 * no longer has (deleted, maybe in another tab), so they are never
 * refetched into not_found.
 */
async function refreshProjects(queryClient: QueryClient): Promise<void> {
	const listKey = apiKey("listProjects");
	await queryClient.invalidateQueries(
		{ queryKey: listKey, exact: true },
		KEEP_IN_FLIGHT,
	);
	const list = queryClient.getQueryData(listKey);
	if (!Array.isArray(list)) return;
	const keys = new Set(list.map((p: { key: string }) => p.key));
	queryClient.removeQueries({
		predicate: ({ queryKey }) => {
			const [name, input] = queryKey as [RouteName, unknown];
			const key = (input as { params?: { key?: string } } | undefined)?.params
				?.key;
			return PROJECT_ITEMS.includes(name) && !!key && !keys.has(key);
		},
	});
}

/** Invalidates the queries a change event touches (`reset`: all of them). */
export async function invalidateForChange(
	queryClient: QueryClient,
	kind: ChangeKind,
	ids: readonly string[],
): Promise<void> {
	if (kind === "reset" || kind === "project") {
		await refreshProjects(queryClient);
	}
	if (kind === "reset") {
		return queryClient.invalidateQueries(
			{ predicate: ({ queryKey }) => queryKey[0] !== "listProjects" },
			KEEP_IN_FLIGHT,
		);
	}
	const { items, lists } = AFFECTS[kind];
	const idSet = new Set(ids);
	return queryClient.invalidateQueries(
		{
			predicate: ({ queryKey }) => {
				const [name, input] = queryKey as [RouteName, unknown];
				if (name === "listProjects") return false;
				if (lists.includes(name)) return true;
				if (!items.includes(name)) return false;
				const params = (
					input as { params?: Record<string, string> } | undefined
				)?.params;
				return Object.values(params ?? {}).some((value) => idSet.has(value));
			},
		},
		KEEP_IN_FLIGHT,
	);
}
