import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { changeEventSchema, routes } from "@uruk/contract";
import { useEffect, useRef, useState } from "react";
import { invalidateForChange, useApiClient } from "../api/queries.js";
import { SseParser } from "./sse.js";

export type LiveStatus = "connecting" | "open" | "reconnecting";

/** Opens the event stream; the default is `ApiClient.stream`. Injectable for tests. */
export type EventStreamFactory = (
	url: string,
	signal: AbortSignal,
) => Promise<ReadableStream<Uint8Array>>;

export const EVENTS_URL = routes.events.path;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export function backoffMs(attempt: number): number {
	return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
}

/**
 * Applies one SSE message (the contract's `changeEventSchema`) to the cache.
 * `reset`, and anything this build can't parse (a newer server's kinds),
 * invalidates everything.
 */
export function applyChange(queryClient: QueryClient, data: string): void {
	let json: unknown;
	try {
		json = JSON.parse(data);
	} catch {
		json = undefined;
	}
	const parsed = changeEventSchema.safeParse(json);
	if (parsed.success) {
		void invalidateForChange(queryClient, parsed.data.kind, parsed.data.ids);
	} else {
		void queryClient.invalidateQueries();
	}
}

/**
 * Streams `/api/events` and invalidates queries by change kind and IDs. When
 * the stream fails or ends it reconnects with exponential backoff. After a
 * reconnect every query is invalidated, since events may have been missed.
 */
export function useLiveUpdates(factory?: EventStreamFactory): LiveStatus {
	const queryClient = useQueryClient();
	const client = useApiClient();
	const [status, setStatus] = useState<LiveStatus>("connecting");
	// The stream must not restart when a caller passes a new factory each render.
	const factoryRef = useRef(factory);
	factoryRef.current = factory;

	useEffect(() => {
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let attempt = 0;

		const connect = async () => {
			try {
				const open: EventStreamFactory =
					factoryRef.current ?? ((url, signal) => client.stream(url, signal));
				const stream = await open(EVENTS_URL, controller.signal);
				if (attempt > 0) void queryClient.invalidateQueries();
				attempt = 0;
				setStatus("open");
				const parser = new SseParser((data) => applyChange(queryClient, data));
				const decoder = new TextDecoder();
				const reader = stream.getReader();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					parser.feed(decoder.decode(value, { stream: true }));
				}
			} catch {
				// Failed or dropped: reconnect below.
			}
			if (controller.signal.aborted) return;
			setStatus("reconnecting");
			timer = setTimeout(connect, backoffMs(attempt));
			attempt++;
		};

		void connect();

		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [queryClient, client]);

	return status;
}
