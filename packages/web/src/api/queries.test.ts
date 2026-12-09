// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../app.js";
import { ToastStore } from "../toast.js";
import { ApiClient } from "./client.js";
import {
	ApiClientContext,
	apiKey,
	invalidateForMutation,
	useApiMutation,
	useApiQuery,
} from "./queries.js";

function wrap(qc: QueryClient, fetchImpl: typeof fetch) {
	const client = new ApiClient(() => {}, fetchImpl);
	return ({ children }: { children: ReactNode }) =>
		createElement(
			QueryClientProvider,
			{ client: qc },
			createElement(ApiClientContext, { value: client }, children),
		);
}

const ok = (data: unknown): typeof fetch =>
	vi.fn(async () => new Response(JSON.stringify({ data })));

const KEYS = {
	ticket1: apiKey("getTicket", { params: { ref: "ur-1" } }),
	ticket2: apiKey("getTicket", { params: { ref: "ur-2" } }),
	tickets: apiKey("listTickets", {}),
	projects: apiKey("listProjects", {}),
} as const;

function seeded() {
	const qc = new QueryClient();
	for (const key of Object.values(KEYS)) qc.setQueryData(key, {});
	const invalidated = () =>
		Object.entries(KEYS)
			.filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
			.map(([name]) => name)
			.sort();
	return { qc, invalidated };
}

describe("useApiQuery", () => {
	it("passes the query signal to fetch; cancelling aborts it without a toast", async () => {
		const store = new ToastStore();
		const qc = createQueryClient(store);
		let signal: AbortSignal | undefined;
		const fetchImpl: typeof fetch = (_url, init) =>
			new Promise((_, reject) => {
				signal = init?.signal ?? undefined;
				signal?.addEventListener("abort", () => reject(signal?.reason));
			});
		renderHook(() => useApiQuery("listProjects"), {
			wrapper: wrap(qc, fetchImpl),
		});
		await waitFor(() => expect(signal).toBeDefined());
		await act(() => qc.cancelQueries());
		expect(signal?.aborted).toBe(true);
		expect(store.snapshot()).toEqual([]);
	});
});

describe("useApiMutation", () => {
	it("invalidates the touched ticket and ticket lists, then runs the caller's callbacks", async () => {
		const { qc, invalidated } = seeded();
		const onMutate = vi.fn();
		const onSuccess = vi.fn(() => {
			expect(invalidated()).toEqual(["ticket1", "tickets"]);
		});
		const { result } = renderHook(
			() => useApiMutation("updateTicket", { onMutate, onSuccess }),
			{ wrapper: wrap(qc, ok({ id: "ur-1" })) },
		);
		await act(() =>
			result.current.mutateAsync({
				params: { ref: "ur-1" },
				body: { title: "x" },
			}),
		);
		expect(onMutate).toHaveBeenCalledOnce();
		expect(onSuccess).toHaveBeenCalledOnce();
		expect(invalidated()).toEqual(["ticket1", "tickets"]);
	});

	it("passes onError through for optimistic rollback", async () => {
		const { qc } = seeded();
		const onError = vi.fn();
		const failing: typeof fetch = vi.fn(
			async () =>
				new Response('{"error":{"code":"conflict","message":"no"}}', {
					status: 409,
				}),
		);
		const { result } = renderHook(
			() => useApiMutation("rankTicket", { onError }),
			{ wrapper: wrap(qc, failing) },
		);
		await act(() =>
			result.current
				.mutateAsync({ params: { ref: "ur-1" }, body: { before: "ur-2" } })
				.catch(() => {}),
		);
		expect(onError).toHaveBeenCalledOnce();
	});
});

describe("invalidateForMutation", () => {
	it("uses the returned item's id (e.g. a created ticket)", async () => {
		const { qc, invalidated } = seeded();
		await invalidateForMutation(qc, "createTicket", {}, { id: "ur-2" });
		expect(invalidated()).toEqual(["ticket2", "tickets"]);
	});

	it("invalidates everything for a mutation with no mapping", async () => {
		const { qc, invalidated } = seeded();
		await invalidateForMutation(qc, "importUr", {}, {});
		expect(invalidated()).toEqual(Object.keys(KEYS).sort());
	});
});
