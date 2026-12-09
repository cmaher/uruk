import { isDeepStrictEqual } from "node:util";
import type { Route } from "@uruk/contract";
import { UrukError } from "@uruk/core";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import type { AppEnv } from "./auth.js";
import { invalidRequest } from "./errors.js";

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

/** Registers a handler for one contract route. */
export type Mount = <R extends Route>(
	route: R,
	handler: RouteHandler<R>,
) => void;

export interface MountOptions {
	/**
	 * Tests only: check every response against `route.response`, failing on
	 * extra keys too (zod strips them), so server/contract drift fails tests.
	 */
	checkResponses?: boolean;
}

/**
 * A `Mount` that registers each handler at the contract route's method and
 * path. Query and body (JSON, or raw text for `text/plain` routes) are parsed
 * with the route's schemas (failures are `invalid_argument`) and the result is
 * wrapped in the `{data}` envelope.
 */
export function mounter(app: Hono<AppEnv>, options: MountOptions = {}): Mount {
	return (route, handler) => {
		app.on(route.method, route.path, async (c) => {
			const query = route.query
				? parse(route.query, singleQuery(c), "query")
				: undefined;
			const body = route.body
				? parse(
						route.body,
						route.contentType === "text/plain"
							? await c.req.text()
							: await readJson(c),
						"body",
					)
				: undefined;
			const input = { params: c.req.param(), query, body };
			const data = handler(input as Parameters<typeof handler>[0]);
			if (options.checkResponses) checkResponse(route, data);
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
