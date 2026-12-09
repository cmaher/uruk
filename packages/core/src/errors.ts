/** Error codes shared with `@uruk/contract`; the server maps each to an HTTP status. */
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

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The only error type core throws for domain failures. */
export class UrukError extends Error {
	override readonly name = "UrukError";

	constructor(
		readonly code: ErrorCode,
		message: string,
	) {
		super(message);
	}
}
