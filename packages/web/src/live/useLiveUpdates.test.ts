// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client.js";
import { ApiClientContext, apiKey } from "../api/queries.js";
import {
	EVENTS_URL,
	type EventSourceFactory,
	type EventSourceLike,
	useLiveUpdates,
} from "./useLiveUpdates.js";

class FakeEventSource implements EventSourceLike {
	onopen: ((ev: Event) => unknown) | null = null;
	onmessage: ((ev: MessageEvent) => unknown) | null = null;
	onerror: ((ev: Event) => unknown) | null = null;
	closed = false;
	constructor(readonly url: string) {}
	close() {
		this.closed = true;
	}
	open() {
		this.onopen?.(new Event("open"));
	}
	send(data: unknown) {
		this.onmessage?.(
			new MessageEvent("message", { data: JSON.stringify(data) }),
		);
	}
	fail() {
		this.onerror?.(new Event("error"));
	}
}

let sources: FakeEventSource[];
const factory = (url: string) => {
	const es = new FakeEventSource(url);
	sources.push(es);
	return es;
};

const KEYS = {
	ticket1: apiKey("getTicket", { params: { ref: "ur-1" } }),
	ticket2: apiKey("getTicket", { params: { ref: "ur-2" } }),
	activities1: apiKey("listActivities", { params: { ref: "ur-1" } }),
	tickets: apiKey("listTickets", {}),
	projects: apiKey("listProjects", {}),
	project: apiKey("getProject", { params: { key: "ur" } }),
} as const;

let healthStatus: number;
let unauthenticated: ReturnType<typeof vi.fn<() => void>>;
let fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>;

function setup(useFactory: () => EventSourceFactory = () => factory) {
	const qc = new QueryClient();
	for (const key of Object.values(KEYS)) qc.setQueryData(key, {});
	const client = new ApiClient(unauthenticated, fetchImpl);
	const wrapper = ({ children }: { children: ReactNode }) =>
		createElement(
			QueryClientProvider,
			{ client: qc },
			createElement(ApiClientContext, { value: client }, children),
		);
	const hook = renderHook(() => useLiveUpdates(useFactory()), { wrapper });
	const invalidated = () =>
		Object.entries(KEYS)
			.filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
			.map(([name]) => name)
			.sort();
	return { qc, hook, invalidated };
}

beforeEach(() => {
	sources = [];
	healthStatus = 200;
	unauthenticated = vi.fn<() => void>();
	fetchImpl = vi.fn<typeof fetch>(async () =>
		healthStatus === 200
			? new Response('{"data":{"status":"ok"}}')
			: new Response(
					'{"error":{"code":"unauthenticated","message":"log in"}}',
					{ status: healthStatus },
				),
	);
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("useLiveUpdates", () => {
	it("subscribes to /api/events and reports open", () => {
		const { hook } = setup();
		expect(sources[0]?.url).toBe(EVENTS_URL);
		expect(hook.result.current).toBe("connecting");
		act(() => sources[0]?.open());
		expect(hook.result.current).toBe("open");
	});

	it("invalidates ticket items by id and ticket lists", () => {
		const { invalidated } = setup();
		act(() => {
			sources[0]?.open();
			sources[0]?.send({ kind: "ticket", ids: ["ur-1"] });
		});
		expect(invalidated()).toEqual(["activities1", "ticket1", "tickets"]);
	});

	it("invalidates project queries for a project event", () => {
		const { invalidated } = setup();
		act(() => sources[0]?.send({ kind: "project", ids: ["ur"] }));
		expect(invalidated()).toEqual(["project", "projects"]);
	});

	it("reset invalidates everything", () => {
		const { invalidated } = setup();
		act(() => sources[0]?.send({ kind: "reset" }));
		expect(invalidated()).toEqual(Object.keys(KEYS).sort());
	});

	it("treats unknown kinds and unparsable data as invalidate-all, not errors", () => {
		const error = vi.spyOn(console, "error");
		const first = setup();
		act(() => sources[0]?.send({ kind: "settings", ids: ["x"] }));
		expect(first.invalidated()).toEqual(Object.keys(KEYS).sort());
		const second = setup();
		act(() =>
			sources[1]?.onmessage?.(
				new MessageEvent("message", { data: "not json" }),
			),
		);
		expect(second.invalidated()).toEqual(Object.keys(KEYS).sort());
		expect(error).not.toHaveBeenCalled();
	});

	it("reconnects with backoff, checking auth first, and refetches everything after", async () => {
		const { hook, invalidated } = setup();
		act(() => {
			sources[0]?.open();
			sources[0]?.fail();
		});
		expect(sources[0]?.closed).toBe(true);
		expect(hook.result.current).toBe("reconnecting");
		await act(() => vi.advanceTimersByTimeAsync(999));
		expect(sources).toHaveLength(1);
		await act(() => vi.advanceTimersByTimeAsync(1));
		expect(fetchImpl).toHaveBeenCalledWith("/api/health", expect.anything());
		expect(sources).toHaveLength(2);
		act(() => sources[1]?.fail());
		await act(() => vi.advanceTimersByTimeAsync(1999));
		expect(sources).toHaveLength(2);
		await act(() => vi.advanceTimersByTimeAsync(1));
		expect(sources).toHaveLength(3);
		expect(invalidated()).toEqual([]);
		act(() => sources[2]?.open());
		expect(hook.result.current).toBe("open");
		expect(invalidated()).toEqual(Object.keys(KEYS).sort());
	});

	it("stops reconnecting and goes to login help when the session is gone", async () => {
		setup();
		healthStatus = 401;
		act(() => sources[0]?.fail());
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(unauthenticated).toHaveBeenCalledOnce();
		expect(sources).toHaveLength(1);
	});

	it("keeps one stream when the factory changes identity across renders", () => {
		const { hook } = setup(() => (url: string) => factory(url));
		hook.rerender();
		hook.rerender();
		expect(sources).toHaveLength(1);
		expect(sources[0]?.closed).toBe(false);
	});

	it("closes the stream on unmount", () => {
		const { hook } = setup();
		hook.unmount();
		expect(sources[0]?.closed).toBe(true);
	});
});
