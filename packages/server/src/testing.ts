import { type IncomingHttpHeaders, request } from "node:http";
import { buildPath, errorEnvelopeSchema, type Route } from "@uruk/contract";
import { type Clock, type Managers, testManagers } from "@uruk/core";
import type { Hono } from "hono";
import type { z } from "zod";
import { createApp } from "./app.js";
import { ChangeHub } from "./changes.js";
import { type AppEnv, SOCKET_ENV } from "./guard.js";

type Init = { body?: unknown; query?: Record<string, string> };

export interface TestApp {
	app: Hono<AppEnv>;
	m: Managers;
	/** Receives the app's change events. */
	hub: ChangeHub;
	/** `app.request` as if over the socket (no auth). */
	request(path: string, init?: RequestInit): Promise<Response>;
	/** Calls a contract route; asserts a 200 whose `data` matches the route's response schema. */
	ok<R extends Route>(
		route: R,
		params?: Record<string, string>,
		init?: Init,
	): Promise<z.output<R["response"]>>;
	/** Calls a contract route expecting an error envelope; returns status and code. */
	fail(
		route: Route,
		params?: Record<string, string>,
		init?: Init,
	): Promise<{ status: number; code: string; message: string }>;
}

/**
 * A fresh app over an in-memory DB, for `app.request()` tests. Requests go in
 * as socket requests. `clock` (e.g. core's `testClock()`) drives session staleness.
 */
export function testApp(clock?: Clock): TestApp {
	const m = testManagers(clock);
	const hub = new ChangeHub();
	const app = createApp(m, {
		hub,
		checkResponses: true,
	});
	const request = async (path: string, init?: RequestInit) =>
		app.request(path, init, SOCKET_ENV);
	const send = (
		route: Route,
		params: Record<string, string> = {},
		init: Init = {},
	) => {
		const query = init.query ? `?${new URLSearchParams(init.query)}` : "";
		return request(buildPath(route.path, params) + query, {
			method: route.method,
			...(init.body === undefined
				? {}
				: {
						body:
							route.contentType === "application/x-ndjson"
								? String(init.body)
								: JSON.stringify(init.body),
						headers: {
							"content-type": route.contentType ?? "application/json",
						},
					}),
		});
	};
	return {
		app,
		m,
		hub,
		request,
		async ok<R extends Route>(
			route: R,
			params?: Record<string, string>,
			init?: Init,
		): Promise<z.output<R["response"]>> {
			const res = await send(route, params, init);
			const json = (await res.json()) as { data: unknown };
			if (res.status !== 200) {
				throw new Error(
					`expected 200, got ${res.status}: ${JSON.stringify(json)}`,
				);
			}
			return route.response.parse(json.data) as z.output<R["response"]>;
		},
		async fail(route, params, init) {
			const res = await send(route, params, init);
			const { error } = errorEnvelopeSchema.parse(await res.json());
			return { status: res.status, ...error };
		},
	};
}

export interface SocketResponse {
	status: number;
	headers: IncomingHttpHeaders;
	body: string;
}

/** A GET over the Unix socket on a fresh connection (no keep-alive reuse across restarts). */
export function socketGet(
	socketPath: string,
	path: string,
): Promise<SocketResponse> {
	return new Promise((resolve, reject) => {
		request({ socketPath, path, agent: false }, (res) => {
			let body = "";
			res.on("data", (chunk) => {
				body += chunk;
			});
			res.on("end", () =>
				resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
			);
		})
			.on("error", reject)
			.end();
	});
}
