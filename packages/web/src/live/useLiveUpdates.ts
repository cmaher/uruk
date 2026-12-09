import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { routes } from "@uruk/contract";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { API_PREFIX, ApiError } from "../api/client.js";
import { invalidateForChange, useApiClient } from "../api/queries.js";

export type LiveStatus = "connecting" | "open" | "reconnecting";

/** The EventSource surface the hook uses, so tests can pass a fake. */
export interface EventSourceLike {
	onopen: ((ev: Event) => unknown) | null;
	onmessage: ((ev: MessageEvent) => unknown) | null;
	onerror: ((ev: Event) => unknown) | null;
	close(): void;
}
export type EventSourceFactory = (url: string) => EventSourceLike;

/** The changes this build can target; the shared schema moves to @uruk/contract with uruk-35. */
const targetedChange = z.object({
	kind: z.enum(["ticket", "feature", "roadmap", "project", "view"]),
	ids: z.array(z.string()),
});

export const EVENTS_URL = `${API_PREFIX}/events`;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export function backoffMs(attempt: number): number {
	return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
}

/**
 * Applies one SSE message to the cache. Anything that isn't a change this
 * build can target (`reset`, a newer server's kinds) invalidates everything.
 */
export function applyChange(queryClient: QueryClient, data: string): void {
	let json: unknown;
	try {
		json = JSON.parse(data);
	} catch {
		json = undefined;
	}
	const parsed = targetedChange.safeParse(json);
	if (parsed.success) {
		void invalidateForChange(queryClient, parsed.data.kind, parsed.data.ids);
	} else {
		void queryClient.invalidateQueries();
	}
}

const defaultFactory: EventSourceFactory = (url) =>
	new EventSource(url, { withCredentials: true });

/**
 * Subscribes to `/api/events` and invalidates queries by change kind and IDs.
 * On error it reconnects with exponential backoff; each reconnect first calls
 * `health` through the API client, so a lost session (401) goes to login help
 * and stops reconnecting instead of looping. After a reconnect every query is
 * invalidated, since events may have been missed while down.
 */
export function useLiveUpdates(
	factory: EventSourceFactory = defaultFactory,
): LiveStatus {
	const queryClient = useQueryClient();
	const client = useApiClient();
	const [status, setStatus] = useState<LiveStatus>("connecting");
	// The stream must not restart when a caller passes a new factory each render.
	const factoryRef = useRef(factory);
	factoryRef.current = factory;

	useEffect(() => {
		let source: EventSourceLike | null = null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let attempt = 0;
		let stopped = false;

		const connect = () => {
			const es = factoryRef.current(EVENTS_URL);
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
				timer = setTimeout(reconnect, backoffMs(attempt));
				attempt++;
			};
		};

		const reconnect = async () => {
			try {
				await client.call(routes.health);
			} catch (err) {
				// The client already sent the user to login help.
				if (err instanceof ApiError && err.status === 401) return;
				// Anything else: the stream's own error drives the next backoff.
			}
			if (!stopped) connect();
		};
		connect();

		return () => {
			stopped = true;
			clearTimeout(timer);
			source?.close();
		};
	}, [queryClient, client]);

	return status;
}
