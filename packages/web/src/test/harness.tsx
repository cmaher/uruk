import {
	QueryClient,
	QueryClientProvider,
	type QueryKey,
} from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import {
	createMemoryRouter,
	type RouteObject,
	RouterProvider,
} from "react-router";
import { afterEach, vi } from "vitest";
import { ApiClient } from "../api/client.js";
import { ApiClientContext } from "../api/queries.js";
import { createQueryClient } from "../app.js";
import { ToastContext, Toaster, ToastStore } from "../toast.js";

// No vitest globals, so Testing Library cannot register its own cleanup.
afterEach(cleanup);

export interface FakeRequest {
	method: string;
	path: string;
	search: URLSearchParams;
	body: unknown;
}

/** A handler returns envelope data, or a Response for errors/delays. */
export type Handler = (req: FakeRequest) => unknown;

/** Fake fetch keyed by `"METHOD /api/path"` (no query string); unknown routes are 404s. */
export function fakeApi(handlers: Record<string, Handler>) {
	const requests: FakeRequest[] = [];
	const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
		const url = new URL(String(input), "http://uruk.test");
		const req: FakeRequest = {
			method: init?.method ?? "GET",
			path: url.pathname,
			search: url.searchParams,
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
		};
		requests.push(req);
		const handler = handlers[`${req.method} ${req.path}`];
		if (!handler) {
			return new Response(
				JSON.stringify({
					error: {
						code: "not_found",
						message: `no fake for ${req.method} ${req.path}`,
					},
				}),
				{ status: 404 },
			);
		}
		const out = await handler(req);
		return out instanceof Response
			? out
			: new Response(JSON.stringify({ data: out }));
	});
	/** Requests other than GETs, in order. */
	const mutations = () => requests.filter((r) => r.method !== "GET");
	return { fetchImpl, requests, mutations };
}

/** `renderHook` wrapper: the QueryClient and an ApiClient over `fetchImpl`. */
export function providers(queryClient: QueryClient, client: ApiClient) {
	return ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>
			<ApiClientContext value={client}>{children}</ApiClientContext>
		</QueryClientProvider>
	);
}

/**
 * A QueryClient with every key in `keys` cached, and `invalidated()`: the
 * names of the keys invalidated since, sorted.
 */
export function seededKeys(keys: Readonly<Record<string, QueryKey>>) {
	const qc = new QueryClient();
	for (const key of Object.values(keys)) qc.setQueryData(key, {});
	const invalidated = () =>
		Object.entries(keys)
			.filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
			.map(([name]) => name)
			.sort();
	return { qc, invalidated };
}

export function errorResponse(status: number, code: string, message: string) {
	return new Response(JSON.stringify({ error: { code, message } }), { status });
}

/** Renders `element` at `path` under a memory router with the real QueryClient and a fake API. */
export function renderAt(
	routes: RouteObject[],
	path: string,
	fetchImpl: typeof fetch,
): {
	router: ReturnType<typeof createMemoryRouter>;
	queryClient: QueryClient;
	toasts: () => string[];
} {
	const store = new ToastStore();
	const queryClient = createQueryClient(store);
	queryClient.setDefaultOptions({ queries: { retry: false } });
	const client = new ApiClient(() => {}, fetchImpl);
	const router = createMemoryRouter(routes, { initialEntries: [path] });
	render(
		<QueryClientProvider client={queryClient}>
			<ApiClientContext value={client}>
				<ToastContext value={store}>
					<RouterProvider router={router} />
					<Toaster store={store} />
				</ToastContext>
			</ApiClientContext>
		</QueryClientProvider>,
	);
	const toasts = () => store.snapshot().map((t) => t.text);
	return { router, queryClient, toasts };
}

export const NOW = "2026-12-01T00:00:00.000Z";

export function ticket(id: string, extra: Record<string, unknown> = {}) {
	return {
		id,
		project: id.split("-")[0],
		repo: null,
		feature: null,
		parent: null,
		type: "task",
		status: "open",
		priority: 2,
		rank: "a0",
		title: `title of ${id}`,
		body: "",
		branch: null,
		created_at: NOW,
		updated_at: NOW,
		children_total: 0,
		children_closed: 0,
		blocked: false,
		meta: {},
		edges: [],
		activities: [],
		...extra,
	};
}
