import { type CallInput, type Route, routeUrl } from "@uruk/contract";
import { z } from "zod";

/** An error the API answered with (or `unreachable`/`malformed` when it didn't), shown as `error[code]: message`. */
export class ApiError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "ApiError";
	}
}

/** Loose on purpose: the SPA must render codes this build doesn't know yet. */
const errorBody = z.object({
	error: z.object({ code: z.string(), message: z.string() }),
});

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface CallOptions {
	/** Caller cancellation (e.g. TanStack's query signal); aborting rejects with the abort reason, not an ApiError. */
	signal?: AbortSignal;
}

/**
 * Same-origin fetch client for the contract routes. uruk has no
 * authentication: exposure is controlled by where the server binds.
 */
export class ApiClient {
	constructor(
		private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
		private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
	) {}

	/**
	 * Opens a long-lived `text/event-stream` (EventSource can't send headers).
	 * No timeout: the caller's signal ends it.
	 */
	async stream(
		path: string,
		signal: AbortSignal,
	): Promise<ReadableStream<Uint8Array>> {
		const res = await this.fetchImpl(path, {
			headers: { accept: "text/event-stream" },
			signal,
		});
		if (!res.ok) throw failure(res.status, await res.text());
		if (!res.body)
			throw new ApiError("malformed", "event stream has no body", res.status);
		return res.body;
	}

	async call<R extends Route>(
		route: R,
		input: CallInput<R> = {},
		options: CallOptions = {},
	): Promise<z.output<R["response"]>> {
		const url = routeUrl(route, input);
		const timeout = AbortSignal.timeout(this.timeoutMs);
		const contentType = route.contentType ?? "application/json";
		const init: RequestInit = {
			method: route.method,
			// Every write declares its type, body or not: the server refuses
			// a write with no or a CORS-safelisted type over TCP.
			headers:
				route.method === "GET"
					? { accept: "application/json" }
					: { accept: "application/json", "content-type": contentType },
			signal: options.signal
				? AbortSignal.any([options.signal, timeout])
				: timeout,
		};
		if (input.body !== undefined) {
			init.body =
				contentType === "application/x-ndjson"
					? String(input.body)
					: JSON.stringify(input.body);
		}
		let res: Response;
		let text: string;
		try {
			res = await this.fetchImpl(url, init);
			text = await res.text();
		} catch (err) {
			if (options.signal?.aborted) throw err;
			if (timeout.aborted) {
				throw new ApiError(
					"unreachable",
					`uruk-server timed out after ${this.timeoutMs / 1000}s: ${route.method} ${url}`,
					0,
				);
			}
			throw new ApiError(
				"unreachable",
				`uruk-server not reachable: ${err instanceof Error ? err.message : String(err)}`,
				0,
			);
		}
		if (!res.ok) throw failure(res.status, text);
		const json = parseJson(text);
		if (typeof json !== "object" || json === null || !("data" in json)) {
			throw new ApiError(
				"malformed",
				`malformed response: ${text.trim().slice(0, 200)}`,
				res.status,
			);
		}
		return json.data as z.output<R["response"]>;
	}
}

/** A caller-initiated abort: not an error worth showing. */
export function isAbort(err: unknown): boolean {
	return err instanceof DOMException && err.name === "AbortError";
}

/** The error for a non-2xx reply. */
function failure(status: number, text: string): ApiError {
	const parsed = errorBody.safeParse(parseJson(text));
	if (parsed.success) {
		const { code, message } = parsed.data.error;
		return new ApiError(code, message, status);
	}
	return new ApiError(
		"malformed",
		`HTTP ${status}: ${text.trim().slice(0, 200)}`,
		status,
	);
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** The toast text for any thrown value. */
export function formatError(err: unknown): string {
	if (err instanceof ApiError) return `error[${err.code}]: ${err.message}`;
	return `error[internal]: ${err instanceof Error ? err.message : String(err)}`;
}
