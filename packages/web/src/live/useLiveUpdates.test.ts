// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client.js";
import { apiKey } from "../api/queries.js";
import { providers, seededKeys } from "../test/harness.js";
import {
	COALESCE_MS,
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

let fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>;

/** Lets pending stream reads and promises settle. */
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Waits out the window in which change events are coalesced. */
const settle = () => advance(COALESCE_MS);

function setup(
	useFactory: () => EventStreamFactory | undefined = () => factory,
) {
	const { qc, invalidated } = seededKeys(KEYS);
	const wrapper = providers(qc, new ApiClient(fetchImpl));
	const hook = renderHook(() => useLiveUpdates(useFactory(), null), {
		wrapper,
	});
	return { qc, hook, invalidated };
}

beforeEach(() => {
	streams = [];
	streamError = undefined;
	fetchImpl = vi.fn<typeof fetch>(
		async () => new Response('{"data":{"status":"ok"}}'),
	);
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("useLiveUpdates", () => {
	it("streams /api/events and reports open", async () => {
		const { hook } = setup();
		expect(hook.result.current).toBe("connecting");
		await flush();
		expect(streams[0]?.url).toBe(EVENTS_URL);
		expect(hook.result.current).toBe("open");
	});

	it("by default fetches the stream with no credentials", async () => {
		const s = new FakeStream(EVENTS_URL, new AbortController().signal);
		fetchImpl.mockResolvedValueOnce(new Response(s.stream));
		const { hook } = setup(() => undefined);
		await flush();
		expect(hook.result.current).toBe("open");
		const [url, init] = fetchImpl.mock.calls[0] ?? [];
		expect(url).toBe("/api/events");
		expect(new Headers(init?.headers).get("authorization")).toBeNull();
		expect(init?.credentials).toBeUndefined();
		expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
	});

	it("invalidates ticket items by id and ticket lists", async () => {
		const { invalidated } = setup();
		await flush();
		streams[0]?.send({ kind: "ticket", ids: ["ur-1"] });
		await settle();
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
		await settle();
		expect(invalidated()).toEqual(["settings"]);
		streams[0]?.send({ kind: "view", ids: ["V-1"] });
		await settle();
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
		await settle();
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
			await settle();
			expect(invalidated()).toEqual(ALL);
			hook.unmount();
		}
	});

	it("coalesces a burst of events into one invalidation round that keeps in-flight refetches", async () => {
		const { qc, invalidated } = setup();
		await flush();
		const spy = vi.spyOn(qc, "invalidateQueries");
		for (let i = 0; i < 200; i++) {
			streams[0]?.send({ kind: "ticket", ids: [`ur-${(i % 2) + 1}`] });
		}
		await flush();
		expect(spy).not.toHaveBeenCalled();
		await settle();
		expect(spy).toHaveBeenCalledOnce();
		expect(spy.mock.calls[0]?.[1]).toEqual({ cancelRefetch: false });
		expect(invalidated()).toEqual([
			"activities1",
			"query",
			"ticket1",
			"ticket2",
			"tickets",
		]);
	});

	it("a reset in a burst invalidates everything once", async () => {
		const { qc, invalidated } = setup();
		await flush();
		const spy = vi.spyOn(qc, "invalidateQueries");
		streams[0]?.send({ kind: "ticket", ids: ["ur-1"] });
		streams[0]?.send({ kind: "reset", ids: [] });
		streams[0]?.send({ kind: "view", ids: ["V-1"] });
		await settle();
		expect(invalidated()).toEqual(ALL);
		// The project list first (to drop deleted projects' queries), then the rest.
		expect(spy).toHaveBeenCalledTimes(2);
	});

	it("reconnects with backoff and refetches everything after", async () => {
		const { hook, invalidated } = setup();
		await flush();
		streams[0]?.fail();
		await flush();
		expect(hook.result.current).toBe("reconnecting");
		await advance(999);
		expect(streams).toHaveLength(1);
		await advance(1);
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
