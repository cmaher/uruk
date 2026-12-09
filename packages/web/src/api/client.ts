import { buildPath, type Route } from "@uruk/contract";
import { z } from "zod";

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

/** Same-origin fetch client for the contract routes; the session cookie authenticates. */
export class ApiClient {
	constructor(
		/** Called on any 401, before the error is thrown. */
		private readonly onUnauthenticated: () => void,
		private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
	) {}

	async call<R extends Route>(
		route: R,
		input: CallInput<R> = {},
	): Promise<z.output<R["response"]>> {
		const url =
			apiPath(buildPath(route.path, input.params)) + queryString(input.query);
		const init: RequestInit = {
			method: route.method,
			credentials: "same-origin",
			headers: { accept: "application/json" },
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
		try {
			res = await this.fetchImpl(url, init);
		} catch (err) {
			throw new ApiError(
				"unreachable",
				`uruk-server not reachable: ${err instanceof Error ? err.message : String(err)}`,
				0,
			);
		}
		if (res.status === 401) this.onUnauthenticated();
		const text = await res.text();
		const json = parseJson(text);
		if (!res.ok) {
			const parsed = errorBody.safeParse(json);
			if (parsed.success) {
				const { code, message } = parsed.data.error;
				throw new ApiError(code, message, res.status);
			}
			throw new ApiError(
				res.status === 401 ? "unauthenticated" : "malformed",
				`HTTP ${res.status}: ${text.trim().slice(0, 200)}`,
				res.status,
			);
		}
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
