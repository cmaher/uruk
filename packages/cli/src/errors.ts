/** Exit codes: 0 ok, 1 server error, 2 usage error, 3 server not reachable. */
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

/** Nothing answers on the socket. */
export class UnreachableError extends Error {
	constructor(socketPath: string) {
		super(
			`uruk-server not running at ${socketPath}; start it with \`uruk server\``,
		);
	}
}

/** Bad or missing arguments detected by the CLI itself. */
export class UsageError extends Error {}
