import { isDeepStrictEqual } from "node:util";
import type { ChangeEvent, Route } from "@uruk/contract";
import { UrukError } from "@uruk/core";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import type { ChangeHub } from "./changes.js";
import { invalidRequest } from "./errors.js";
import type { AppEnv } from "./guard.js";

/** `:name` placeholders of a contract path, as a union of names. */
type ParamNames<P extends string> =
	P extends `${string}:${infer Name}/${infer Rest}`
		? Name | ParamNames<`/${Rest}`>
		: P extends `${string}:${infer Name}`
			? Name
			: never;

type Parsed<S> = S extends z.ZodType ? z.output<S> : undefined;

export interface RouteInput<R extends Route> {
	params: Record<ParamNames<R["path"]>, string>;
	query: Parsed<R extends { query: infer Q } ? Q : undefined>;
	body: Parsed<R extends { body: infer B } ? B : undefined>;
}

export type RouteHandler<R extends Route> = (
	input: RouteInput<R>,
) => z.input<R["response"]>;

/**
 * What a mutating route changed, in two phases: called with the parsed input
 * before the handler runs (to capture state the mutation will change, e.g. a
 * ticket's old parent chain), it returns the function that turns the
 * handler's result into the events to publish.
 */
export type Emits<R extends Route> = (
	input: RouteInput<R>,
) => (data: z.input<R["response"]>) => ChangeEvent[];

/** For mutating routes whose changes no client shows. */
export const NO_CHANGES = () => () => [];

/**
 * Registers a handler for one contract route. Every mutating (non-GET) route
 * must declare its `emits`; GET routes take none.
 */
export type Mount = <R extends Route>(
	route: R,
	handler: RouteHandler<R>,
	...emits: R["method"] extends "GET" ? [] : [Emits<R>]
) => void;

export interface MountOptions {
	/** Receives each successful mutation's events. */
	hub: ChangeHub;
	/**
	 * Tests only: check every response against `route.response`, failing on
	 * extra keys too (zod strips them), so server/contract drift fails tests.
	 */
	checkResponses?: boolean;
}

/**
 * A `Mount` that registers each handler at the contract route's method and
 * path. Query and body (JSON, or raw text for `application/x-ndjson` routes) are parsed
 * with the route's schemas (failures are `invalid_argument`) and the result is
 * wrapped in the `{data}` envelope. A mutating route's events are published
 * only after its handler returned.
 */
export function mounter(app: Hono<AppEnv>, options: MountOptions): Mount {
	return (route, handler, ...declared) => {
		const emits = declared[0] as Emits<typeof route> | undefined;
		if (route.method !== "GET" && emits === undefined) {
			throw new Error(
				`${route.method} ${route.path} is mutating and must declare emits`,
			);
		}
		app.on(route.method, route.path, async (c) => {
			const query = route.query
				? parse(route.query, singleQuery(c), "query")
				: undefined;
			const body = route.body
				? parse(
						route.body,
						route.contentType === "application/x-ndjson"
							? await c.req.text()
							: await readJson(c),
						"body",
					)
				: undefined;
			const input = { params: c.req.param(), query, body } as Parameters<
				typeof handler
			>[0];
			const after = emits?.(input);
			const data = handler(input);
			if (options.checkResponses) checkResponse(route, data);
			for (const event of after?.(data) ?? []) options.hub.publish(event);
			return c.json({ data });
		});
	};
}

/** The query as one value per key; a repeated key is an error. */
function singleQuery(c: Context): Record<string, string> {
	const query: Record<string, string> = {};
	for (const [key, values] of Object.entries(c.req.queries())) {
		if (values.length > 1) {
			throw new UrukError(
				"invalid_argument",
				`query parameter ${key} given more than once; use a comma-separated list`,
			);
		}
		query[key] = values[0] ?? "";
	}
	return query;
}

function checkResponse(route: Route, data: unknown): void {
	const json: unknown = JSON.parse(JSON.stringify(data) ?? "null");
	const parsed = route.response.safeParse(json);
	if (!parsed.success) {
		throw new Error(
			`response for ${route.method} ${route.path} breaks the contract: ${parsed.error.message}`,
		);
	}
	if (!isDeepStrictEqual(parsed.data, json)) {
		throw new Error(
			`response for ${route.method} ${route.path} has keys the contract does not declare`,
		);
	}
}

function parse(schema: z.ZodType, value: unknown, where: string): unknown {
	const result = schema.safeParse(value);
	if (!result.success) throw invalidRequest(where, result.error);
	return result.data;
}

async function readJson(c: Context): Promise<unknown> {
	const text = await c.req.text();
	try {
		return JSON.parse(text);
	} catch {
		throw new UrukError("invalid_argument", "request body must be JSON");
	}
}
