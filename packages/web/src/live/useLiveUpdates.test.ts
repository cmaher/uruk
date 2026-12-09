// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiKey } from "../api/queries.js";
import {
	EVENTS_URL,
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

function setup() {
	const qc = new QueryClient();
	for (const key of Object.values(KEYS)) qc.setQueryData(key, {});
	const wrapper = ({ children }: { children: ReactNode }) =>
		createElement(QueryClientProvider, { client: qc }, children);
	const hook = renderHook(() => useLiveUpdates(factory), { wrapper });
	const invalidated = () =>
		Object.entries(KEYS)
			.filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
			.map(([name]) => name)
			.sort();
	return { qc, hook, invalidated };
}

beforeEach(() => {
	sources = [];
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

	it("ignores malformed events", () => {
		const { invalidated } = setup();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		act(() => sources[0]?.send({ kind: "nope" }));
		expect(invalidated()).toEqual([]);
		expect(error).toHaveBeenCalledOnce();
	});

	it("reconnects with backoff and refetches everything after reconnecting", () => {
		const { hook, invalidated } = setup();
		act(() => {
			sources[0]?.open();
			sources[0]?.fail();
		});
		expect(sources[0]?.closed).toBe(true);
		expect(hook.result.current).toBe("reconnecting");
		act(() => vi.advanceTimersByTime(999));
		expect(sources).toHaveLength(1);
		act(() => vi.advanceTimersByTime(1));
		expect(sources).toHaveLength(2);
		act(() => sources[1]?.fail());
		act(() => vi.advanceTimersByTime(1999));
		expect(sources).toHaveLength(2);
		act(() => vi.advanceTimersByTime(1));
		expect(sources).toHaveLength(3);
		expect(invalidated()).toEqual([]);
		act(() => sources[2]?.open());
		expect(hook.result.current).toBe("open");
		expect(invalidated()).toEqual(Object.keys(KEYS).sort());
	});

	it("closes the stream on unmount", () => {
		const { hook } = setup();
		hook.unmount();
		expect(sources[0]?.closed).toBe(true);
	});
});
