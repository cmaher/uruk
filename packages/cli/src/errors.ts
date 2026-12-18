/**
 * Exit codes: 0 ok; 1 the server answered with an error envelope, or a local
 * step failed (`FailedError`: git, gh, rex, tailscale, the opener; or a
 * `DreamError`); 2 usage or local setup error (bad args, bad config); 3 server
 * not reachable (connection failed, timed out or answered with something other
 * than an envelope).
 */
export const EXIT = { ok: 0, server: 1, usage: 2, unreachable: 3 } as const;

/** The server answered with an error envelope. */
export class ServerError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** `call`'s value, or `null` when the server answers `not_found`. */
export async function orNotFound<T>(call: Promise<T>): Promise<T | null> {
	try {
		return await call;
	} catch (err) {
		if (err instanceof ServerError && err.code === "not_found") return null;
		throw err;
	}
}

/** The request never got a well-formed answer from the server. */
export class UnreachableError extends Error {}

/** Bad or missing arguments, or bad local setup, detected by the CLI itself. */
export class UsageError extends Error {}

/** A local program (git, gh, rex, tailscale, the opener) failed or stopped for the user: exit 1. */
export class FailedError extends Error {}
