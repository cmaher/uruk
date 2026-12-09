import { type ChangeEvent, routes } from "@uruk/contract";
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { ChangeHub } from "../changes.js";
import type { AppEnv } from "../guard.js";

export const HEARTBEAT_MS = 25_000;

/**
 * `GET /api/events`: each published change as an unnamed `data:` JSON message,
 * and a `:` comment every `heartbeatMs` so proxies keep the stream open. Auth
 * is the app's middleware, as for every `/api` route. The subscription and
 * timer end when the client goes away.
 */
export function eventRoutes(
	app: Hono<AppEnv>,
	hub: ChangeHub,
	heartbeatMs = HEARTBEAT_MS,
): void {
	app.on(routes.events.method, routes.events.path, (c) =>
		streamSSE(c, async (stream) => {
			// Writes are serialized so an event never interleaves with a heartbeat.
			let writing = Promise.resolve();
			const send = (text: string) => {
				writing = writing.then(() => stream.write(text).then(() => {}));
			};
			const unsubscribe = hub.subscribe((event: ChangeEvent) => {
				send(`data: ${JSON.stringify(event)}\n\n`);
			});
			const timer = setInterval(() => send(":\n\n"), heartbeatMs);
			const closed = new Promise<void>((resolve) => {
				stream.onAbort(() => {
					unsubscribe();
					clearInterval(timer);
					resolve();
				});
			});
			// Flush headers so the client sees the stream open immediately.
			send(":\n\n");
			await closed;
			await writing;
		}),
	);
}
