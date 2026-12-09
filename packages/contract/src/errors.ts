import { z } from "zod";

/** Must stay identical to `ERROR_CODES` in `@uruk/core` (checked by a server test). */
export const ERROR_CODES = [
	"not_found",
	"invalid_argument",
	"invalid_parent",
	"cycle",
	"conflict",
	"unauthenticated",
	"forbidden",
	"internal",
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

const HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
	not_found: 404,
	invalid_argument: 400,
	invalid_parent: 400,
	cycle: 409,
	conflict: 409,
	unauthenticated: 401,
	forbidden: 403,
	internal: 500,
};

export function httpStatusFor(code: ErrorCode): number {
	return HTTP_STATUS[code];
}
