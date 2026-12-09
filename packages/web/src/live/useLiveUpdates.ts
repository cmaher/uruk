import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { changeEventSchema, routes } from "@uruk/contract";
import { useEffect, useRef, useState } from "react";
import { invalidateForChange, useApiClient } from "../api/queries.js";
import {
	browserShare,
	type LiveSink,
	type Share,
	shareStream,
} from "./share.js";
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
 * Reads `/api/events` into `sink` until `signal` aborts. When the stream
 * fails or ends it reconnects with exponential backoff, and after a reconnect
 * it asks for a resync, since events may have been missed.
 */
export function runEventStream(
	open: EventStreamFactory,
	sink: LiveSink,
	signal: AbortSignal,
): void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let attempt = 0;
	signal.addEventListener("abort", () => clearTimeout(timer), { once: true });

	const connect = async () => {
		try {
			const stream = await open(EVENTS_URL, signal);
			if (attempt > 0) sink.resync();
			attempt = 0;
			sink.status("open");
			const parser = new SseParser((data) => sink.data(data));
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
		if (signal.aborted) return;
		sink.status("reconnecting");
		timer = setTimeout(connect, backoffMs(attempt));
		attempt++;
	};
	void connect();
}

/**
 * Keeps the query cache live from `/api/events`, invalidating by change kind
 * and IDs (everything after a reconnect). Tabs share one stream through
 * `share` (`shareStream`; default the browser's, read once per mount);
 * `null` gives this tab its own.
 */
export function useLiveUpdates(
	factory?: EventStreamFactory,
	share?: Share | null,
): LiveStatus {
	const queryClient = useQueryClient();
	const client = useApiClient();
	const [status, setStatus] = useState<LiveStatus>("connecting");
	// The stream must not restart when a caller passes a new factory or share each render.
	const factoryRef = useRef(factory);
	factoryRef.current = factory;
	const shareRef = useRef(share);

	useEffect(() => {
		const controller = new AbortController();
		const open: EventStreamFactory = (url, signal) =>
			(factoryRef.current ?? ((u, s) => client.stream(u, s)))(url, signal);
		const sink: LiveSink = {
			data: (data) => applyChange(queryClient, data),
			resync: () => void queryClient.invalidateQueries(),
			status: setStatus,
		};
		shareStream(
			(target, signal) => runEventStream(open, target, signal),
			sink,
			controller.signal,
			shareRef.current === undefined ? browserShare() : shareRef.current,
		);
		return () => controller.abort();
	}, [queryClient, client]);

	return status;
}
