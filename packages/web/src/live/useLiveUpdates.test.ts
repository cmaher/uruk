// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client.js";
import { ApiClientContext, apiKey } from "../api/queries.js";
import { TOKEN_KEY } from "../auth.js";
import {
	EVENTS_URL,
	type EventStreamFactory,
	useLiveUpdates,
} from "./useLiveUpdates.js";

/** A server event stream the test writes to. */
class FakeStream {
	private controller!: ReadableStreamDefaultController<Uint8Array>;
	readonly stream = new ReadableStream<Uint8Array>({
		start: (c) => {
			this.controller = c;
		},
	});
	constructor(
		readonly url: string,
		readonly signal: AbortSignal,
	) {
		signal.addEventListener("abort", () => this.fail(signal.reason));
	}
	push(text: string) {
		this.controller.enqueue(new TextEncoder().encode(text));
	}
	send(data: unknown) {
		this.push(`data: ${JSON.stringify(data)}\n\n`);
	}
	end() {
		this.controller.close();
	}
	fail(reason: unknown = new Error("dropped")) {
		try {
			this.controller.error(reason);
		} catch {
			// already closed
		}
	}
}

let streams: FakeStream[];
let streamError: unknown;
const factory: EventStreamFactory = (url, signal) => {
	if (streamError) return Promise.reject(streamError);
	const s = new FakeStream(url, signal);
	streams.push(s);
	return Promise.resolve(s.stream);
};

const KEYS = {
	ticket1: apiKey("getTicket", { params: { ref: "ur-1" } }),
	ticket2: apiKey("getTicket", { params: { ref: "ur-2" } }),
	activities1: apiKey("listActivities", { params: { ref: "ur-1" } }),
	tickets: apiKey("listTickets", {}),
	projects: apiKey("listProjects", {}),
	project: apiKey("getProject", { params: { key: "ur" } }),
	settings: apiKey("getSettings", {}),
	views: apiKey("listViews", {}),
	query: apiKey("queryTickets", { query: { q: "x" } }),
} as const;
const ALL = Object.keys(KEYS).sort();

let healthStatus: number;
let unauthenticated: ReturnType<typeof vi.fn<() => void>>;
let fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>;

/** Lets pending stream reads and promises settle. */
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function setup(
	useFactory: () => EventStreamFactory | undefined = () => factory,
) {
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
	streams = [];
	streamError = undefined;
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
	localStorage.clear();
});

describe("useLiveUpdates", () => {
	it("streams /api/events and reports open", async () => {
		const { hook } = setup();
		expect(hook.result.current).toBe("connecting");
		await flush();
		expect(streams[0]?.url).toBe(EVENTS_URL);
		expect(hook.result.current).toBe("open");
	});

	it("by default fetches the stream with the stored bearer token", async () => {
		localStorage.setItem(TOKEN_KEY, "tok-1");
		const s = new FakeStream(EVENTS_URL, new AbortController().signal);
		fetchImpl.mockResolvedValueOnce(new Response(s.stream));
		const { hook } = setup(() => undefined);
		await flush();
		expect(hook.result.current).toBe("open");
		const [url, init] = fetchImpl.mock.calls[0] ?? [];
		expect(url).toBe("/api/events");
		expect(new Headers(init?.headers).get("authorization")).toBe(
			"Bearer tok-1",
		);
		expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
	});

	it("invalidates ticket items by id and ticket lists", async () => {
		const { invalidated } = setup();
		await flush();
		streams[0]?.send({ kind: "ticket", ids: ["ur-1"] });
		await flush();
		expect(invalidated()).toEqual([
			"activities1",
			"query",
			"ticket1",
			"tickets",
		]);
	});

	it("targets the contract's view and settings kinds", async () => {
		const { invalidated } = setup();
		await flush();
		streams[0]?.send({ kind: "settings", ids: ["theme"] });
		await flush();
		expect(invalidated()).toEqual(["settings"]);
		streams[0]?.send({ kind: "view", ids: ["V-1"] });
		await flush();
		expect(invalidated()).toEqual(["settings", "views"]);
	});

	it("parses events split across chunks and ignores heartbeats", async () => {
		const { invalidated } = setup();
		await flush();
		streams[0]?.push(": heartbeat\n\n");
		await flush();
		expect(invalidated()).toEqual([]);
		for (const chunk of [
			"da",
			'ta: {"kind":"proj',
			'ect","ids":["ur"]}\r',
			"\n\r\n",
		]) {
			streams[0]?.push(chunk);
			await flush();
		}
		expect(invalidated()).toEqual(["project", "projects"]);
	});

	it("reset, unknown kinds and unparsable data invalidate everything", async () => {
		for (const data of [
			'{"kind":"reset","ids":[]}',
			'{"kind":"galaxy","ids":["x"]}',
			"not json",
		]) {
			const { invalidated, hook } = setup();
			await flush();
			streams.at(-1)?.push(`data: ${data}\n\n`);
			await flush();
			expect(invalidated()).toEqual(ALL);
			hook.unmount();
		}
	});

	it("reconnects with backoff, probing health first, and refetches everything after", async () => {
		const { hook, invalidated } = setup();
		await flush();
		streams[0]?.fail();
		await flush();
		expect(hook.result.current).toBe("reconnecting");
		await advance(999);
		expect(streams).toHaveLength(1);
		await advance(1);
		expect(fetchImpl).toHaveBeenCalledWith("/api/health", expect.anything());
		expect(streams).toHaveLength(2);
		expect(hook.result.current).toBe("open");
		expect(invalidated()).toEqual(ALL);
	});

	it("backs off further while reconnects keep failing, and reconnects when a stream ends", async () => {
		setup();
		await flush();
		streams[0]?.end();
		await flush();
		await advance(1000);
		expect(streams).toHaveLength(2);
		streamError = new ApiError("unreachable", "down", 0);
		streams[1]?.fail();
		await flush();
		await advance(1000);
		await advance(2000);
		streamError = undefined;
		await advance(3999);
		expect(streams).toHaveLength(2);
		await advance(1);
		expect(streams).toHaveLength(3);
	});

	it("stops when the health probe says the session is gone", async () => {
		setup();
		await flush();
		healthStatus = 401;
		streams[0]?.fail();
		await flush();
		await advance(60_000);
		expect(unauthenticated).toHaveBeenCalledOnce();
		expect(streams).toHaveLength(1);
	});

	it("stops when the stream itself is refused with 401", async () => {
		streamError = new ApiError("unauthenticated", "log in", 401);
		const { hook } = setup();
		await advance(60_000);
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(hook.result.current).toBe("connecting");
	});

	it("keeps one stream when the factory changes identity across renders", async () => {
		const { hook } = setup(() => (url, signal) => factory(url, signal));
		await flush();
		hook.rerender();
		hook.rerender();
		await flush();
		expect(streams).toHaveLength(1);
		expect(streams[0]?.signal.aborted).toBe(false);
	});

	it("aborts the stream on unmount and does not reconnect", async () => {
		const { hook } = setup();
		await flush();
		hook.unmount();
		expect(streams[0]?.signal.aborted).toBe(true);
		await advance(60_000);
		expect(streams).toHaveLength(1);
	});
});
