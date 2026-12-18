import {
	type ErrorCode,
	type ErrorEnvelope,
	httpStatusFor,
} from "@uruk/contract";
import { UrukError } from "@uruk/core";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";

function errorJson(c: Context, code: ErrorCode, message: string): Response {
	const body: ErrorEnvelope = { error: { code, message } };
	return c.json(body, httpStatusFor(code) as ContentfulStatusCode);
}

/** UrukError → its status and envelope; anything else → 500 `internal`, stack to stderr only. */
export function handleError(err: unknown, c: Context): Response {
	if (err instanceof UrukError) return errorJson(c, err.code, err.message);
	console.error(`uruk-server: ${c.req.method} ${c.req.path} failed:`, err);
	return errorJson(c, "internal", "internal server error");
}

export function handleNotFound(c: Context): Response {
	return errorJson(
		c,
		"not_found",
		`no route for ${c.req.method} ${c.req.path}`,
	);
}

/** A zod failure on request `where` (body/query) as an `invalid_argument` UrukError. */
export function invalidRequest(where: string, error: z.ZodError): UrukError {
	const issues = error.issues.map((issue) => {
		const path = [where, ...issue.path.map(String)].join(".");
		return `${path}: ${issue.message}`;
	});
	return new UrukError("invalid_argument", issues.join("; "));
}
