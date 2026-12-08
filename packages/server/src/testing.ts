import { buildPath, errorEnvelopeSchema, type Route } from "@uruk/contract";
import { testDb } from "@uruk/core";
import type { Hono } from "hono";
import type { z } from "zod";
import { createApp, createManagers, type Managers } from "./app.js";

export interface TestApp {
	app: Hono;
	m: Managers;
	/** Calls a contract route; asserts a 200 whose `data` matches the route's response schema. */
	ok<R extends Route>(
		route: R,
		params?: Record<string, string>,
		init?: { body?: unknown; query?: Record<string, string> },
	): Promise<z.output<R["response"]>>;
	/** Calls a contract route expecting an error envelope; returns status and code. */
	fail(
		route: Route,
		params?: Record<string, string>,
		init?: { body?: unknown; query?: Record<string, string> },
	): Promise<{ status: number; code: string; message: string }>;
}

/** A fresh app over an in-memory DB, for `app.request()` tests. */
export function testApp(): TestApp {
	const m = createManagers(testDb());
	const app = createApp(m, { checkResponses: true });
	const send = (
		route: Route,
		params: Record<string, string> = {},
		init: { body?: unknown; query?: Record<string, string> } = {},
	) => {
		const query = init.query ? `?${new URLSearchParams(init.query)}` : "";
		return app.request(buildPath(route.path, params) + query, {
			method: route.method,
			...(init.body === undefined
				? {}
				: {
						body:
							route.contentType === "text/plain"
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
		async ok<R extends Route>(
			route: R,
			params?: Record<string, string>,
			init?: { body?: unknown; query?: Record<string, string> },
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
