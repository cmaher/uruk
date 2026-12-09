import { buildPath, type Route } from "@uruk/contract";
import { z } from "zod";
import { browserTokens, type TokenStore } from "../auth.js";

type QueryOf<R extends Route> = R extends { query: infer Q extends z.ZodType }
	? z.input<Q>
	: never;
type BodyOf<R extends Route> = R extends { body: infer B extends z.ZodType }
	? z.input<B>
	: never;

export interface CallInput<R extends Route> {
	params?: Record<string, string>;
	query?: QueryOf<R>;
	body?: BodyOf<R>;
}

export const API_PREFIX = "/api";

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

/**
 * Loose on purpose: the SPA must render codes this build doesn't know yet
 * (e.g. `unauthenticated`, `forbidden`) rather than fail to parse them.
 */
const errorBody = z.object({
	error: z.object({ code: z.string(), message: z.string() }),
});

/** Contract paths live under `/api`; until every route carries the prefix the client adds it. */
export function apiPath(path: string): string {
	return path.startsWith(`${API_PREFIX}/`) ? path : `${API_PREFIX}${path}`;
}

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface CallOptions {
	/** Caller cancellation (e.g. TanStack's query signal); aborting rejects with the abort reason, not an ApiError. */
	signal?: AbortSignal;
	/**
	 * Use this token instead of the stored one (the login page probing a new
	 * token); a 401 then neither clears the stored token nor redirects.
	 */
	token?: string;
}

/**
 * Same-origin fetch client for the contract routes. Every request carries
 * `Authorization: Bearer <stored token>`; the browser sends no cookies.
 */
export class ApiClient {
	constructor(
		/** Called on any 401 (after the stored token is cleared), before the error is thrown. */
		private readonly onUnauthenticated: () => void,
		private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
		private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
		private readonly tokens: TokenStore = browserTokens,
	) {}

	private headers(
		accept: string,
		token: string | null,
	): Record<string, string> {
		return token ? { accept, authorization: `Bearer ${token}` } : { accept };
	}

	/**
	 * The error for a non-2xx reply. A 401 for the stored token drops it and
	 * leaves for login help; one for a token that has since been replaced
	 * (a stale request) or for a probed token changes nothing.
	 */
	private failure(
		status: number,
		text: string,
		sent: { token: string | null; stored: boolean },
	): ApiError {
		if (status === 401 && sent.stored && this.tokens.get() === sent.token) {
			this.tokens.clear();
			this.onUnauthenticated();
		}
		const parsed = errorBody.safeParse(parseJson(text));
		if (parsed.success) {
			const { code, message } = parsed.data.error;
			return new ApiError(code, message, status);
		}
		return new ApiError(
			status === 401 ? "unauthenticated" : "malformed",
			`HTTP ${status}: ${text.trim().slice(0, 200)}`,
			status,
		);
	}

	/**
	 * Opens a long-lived `text/event-stream` (EventSource can't send headers).
	 * No timeout: the caller's signal ends it.
	 */
	async stream(
		path: string,
		signal: AbortSignal,
	): Promise<ReadableStream<Uint8Array>> {
		const token = this.tokens.get();
		const res = await this.fetchImpl(apiPath(path), {
			headers: this.headers("text/event-stream", token),
			signal,
		});
		if (!res.ok) {
			throw this.failure(res.status, await res.text(), { token, stored: true });
		}
		if (!res.body)
			throw new ApiError("malformed", "event stream has no body", res.status);
		return res.body;
	}

	async call<R extends Route>(
		route: R,
		input: CallInput<R> = {},
		options: CallOptions = {},
	): Promise<z.output<R["response"]>> {
		const url =
			apiPath(buildPath(route.path, input.params)) + queryString(input.query);
		const timeout = AbortSignal.timeout(this.timeoutMs);
		const sent =
			options.token === undefined
				? { token: this.tokens.get(), stored: true }
				: { token: options.token, stored: false };
		const init: RequestInit = {
			method: route.method,
			headers: this.headers("application/json", sent.token),
			signal: options.signal
				? AbortSignal.any([options.signal, timeout])
				: timeout,
		};
		if (input.body !== undefined) {
			const contentType = route.contentType ?? "application/json";
			init.headers = { ...init.headers, "content-type": contentType };
			init.body =
				contentType === "text/plain"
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
		if (!res.ok) throw this.failure(res.status, text, sent);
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

/** `?k=v&…` from the defined entries; lists are already comma-joined strings. */
function queryString(query: unknown): string {
	if (typeof query !== "object" || query === null) return "";
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) {
		if (value !== undefined) params.set(key, String(value));
	}
	const text = params.toString();
	return text ? `?${text}` : "";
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
