import type { Route } from "@uruk/contract";
import { UrukError } from "@uruk/core";
import type { Context, Hono } from "hono";
import type { z } from "zod";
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

/**
 * Registers `handler` at the contract route's method and path. Query and body
 * are parsed with the route's schemas (failures are `invalid_argument`) and the
 * result is wrapped in the `{data}` envelope.
 */
export function mount<R extends Route>(
	app: Hono,
	route: R,
	handler: RouteHandler<R>,
): void {
	app.on(route.method, route.path, async (c) => {
		const query = route.query
			? parse(route.query, c.req.query(), "query")
			: undefined;
		const body = route.body
			? parse(route.body, await readJson(c), "body")
			: undefined;
		const input = { params: c.req.param(), query, body } as RouteInput<R>;
		return c.json({ data: handler(input) });
	});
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
