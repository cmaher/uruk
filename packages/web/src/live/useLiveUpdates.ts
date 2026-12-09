import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { API_PREFIX } from "../api/client.js";
import { invalidateForChange } from "../api/queries.js";

export type LiveStatus = "connecting" | "open" | "reconnecting";

/** The EventSource surface the hook uses, so tests can pass a fake. */
export interface EventSourceLike {
	onopen: ((ev: Event) => unknown) | null;
	onmessage: ((ev: MessageEvent) => unknown) | null;
	onerror: ((ev: Event) => unknown) | null;
	close(): void;
}
export type EventSourceFactory = (url: string) => EventSourceLike;

const changeEvent = z.discriminatedUnion("kind", [
	z.object({
		kind: z.enum(["ticket", "feature", "roadmap", "project", "view"]),
		ids: z.array(z.string()),
	}),
	z.object({ kind: z.literal("reset") }),
]);

export const EVENTS_URL = `${API_PREFIX}/events`;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export function backoffMs(attempt: number): number {
	return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
}

/** Applies one SSE message to the cache; malformed messages are logged, not fatal. */
export function applyChange(queryClient: QueryClient, data: string): void {
	let parsed: z.infer<typeof changeEvent>;
	try {
		parsed = changeEvent.parse(JSON.parse(data));
	} catch (err) {
		console.error("uruk: ignoring malformed change event", data, err);
		return;
	}
	if (parsed.kind === "reset") void queryClient.invalidateQueries();
	else void invalidateForChange(queryClient, parsed.kind, parsed.ids);
}

const defaultFactory: EventSourceFactory = (url) =>
	new EventSource(url, { withCredentials: true });

/**
 * Subscribes to `/api/events` and invalidates queries by change kind and IDs.
 * On error it reconnects with exponential backoff; after a reconnect every
 * query is invalidated, since events may have been missed while down.
 */
export function useLiveUpdates(
	factory: EventSourceFactory = defaultFactory,
): LiveStatus {
	const queryClient = useQueryClient();
	const [status, setStatus] = useState<LiveStatus>("connecting");

	useEffect(() => {
		let source: EventSourceLike | null = null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let attempt = 0;
		let stopped = false;

		const connect = () => {
			const es = factory(EVENTS_URL);
			source = es;
			es.onopen = () => {
				if (attempt > 0) void queryClient.invalidateQueries();
				attempt = 0;
				setStatus("open");
			};
			es.onmessage = (ev) => applyChange(queryClient, String(ev.data));
			es.onerror = () => {
				es.close();
				if (stopped) return;
				setStatus("reconnecting");
				timer = setTimeout(connect, backoffMs(attempt));
				attempt++;
			};
		};
		connect();

		return () => {
			stopped = true;
			clearTimeout(timer);
			source?.close();
		};
	}, [factory, queryClient]);

	return status;
}
