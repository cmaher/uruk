import { request } from "node:http";
import { UnreachableError } from "./errors.js";

export interface Outgoing {
	method: string;
	path: string;
	payload: string | undefined;
	contentType: string;
}

export interface Incoming {
	status: number;
	text: string;
}

/** Carries one request to uruk-server; every failure to get an answer is an `UnreachableError`. */
export interface Transport {
	/** Where requests go, for messages; never holds credentials. */
	readonly label: string;
	send(req: Outgoing, timeoutMs: number): Promise<Incoming>;
}

/** The local server's Unix socket (trusted, no auth). */
export class SocketTransport implements Transport {
	constructor(readonly label: string) {}

	send(req: Outgoing, timeoutMs: number): Promise<Incoming> {
		return new Promise((resolve, reject) => {
			const headers: Record<string, string | number> = {};
			if (req.payload !== undefined) {
				headers["content-type"] = req.contentType;
				headers["content-length"] = Buffer.byteLength(req.payload);
			}
			const outgoing = request(
				{ socketPath: this.label, path: req.path, method: req.method, headers },
				(res) => {
					let text = "";
					res.setEncoding("utf8");
					res.on("data", (chunk: string) => {
						text += chunk;
					});
					res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
					res.on("error", (err) => reject(this.unreachable(err)));
				},
			);
			outgoing.setTimeout(timeoutMs, () => {
				outgoing.destroy(timedOut(this.label, timeoutMs));
			});
			outgoing.on("error", (err) => reject(this.unreachable(err)));
			outgoing.end(req.payload);
		});
	}

	private unreachable(err: NodeJS.ErrnoException): UnreachableError {
		if (err instanceof UnreachableError) return err;
		if (err.code === "ENOENT" || err.code === "ECONNREFUSED") {
			return new UnreachableError(
				`uruk-server not running at ${this.label}; start it with \`uruk server\``,
			);
		}
		return new UnreachableError(
			`uruk-server not reachable at ${this.label}: ${err.message}`,
		);
	}
}

/**
 * A remote uruk-server over HTTP(S) with the bearer token. Redirects are
 * refused so the token only ever goes to the configured origin.
 */
export class HttpTransport implements Transport {
	constructor(
		readonly label: string,
		private readonly token: string,
	) {}

	async send(req: Outgoing, timeoutMs: number): Promise<Incoming> {
		const headers: Record<string, string> = {
			authorization: `Bearer ${this.token}`,
		};
		if (req.payload !== undefined) headers["content-type"] = req.contentType;
		try {
			const res = await fetch(`${this.label}${req.path}`, {
				method: req.method,
				headers,
				...(req.payload === undefined ? {} : { body: req.payload }),
				redirect: "error",
				signal: AbortSignal.timeout(timeoutMs),
			});
			return { status: res.status, text: await res.text() };
		} catch (err) {
			if (err instanceof Error && err.name === "TimeoutError") {
				throw timedOut(this.label, timeoutMs);
			}
			const cause = err instanceof Error && err.cause instanceof Error;
			const reason = cause ? (err.cause as Error).message : String(err);
			throw new UnreachableError(
				`uruk-server not reachable at ${this.label}: ${reason}`,
			);
		}
	}
}

function timedOut(label: string, timeoutMs: number): UnreachableError {
	return new UnreachableError(
		`uruk-server did not respond within ${timeoutMs / 1000}s at ${label}`,
	);
}
