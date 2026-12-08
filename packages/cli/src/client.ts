import { request } from "node:http";
import { buildPath, errorEnvelopeSchema, type Route } from "@uruk/contract";
import type { z } from "zod";
import { ServerError, UnreachableError } from "./errors.js";

type QueryOf<R extends Route> = R extends { query: infer Q extends z.ZodType }
	? z.input<Q>
	: never;
type BodyOf<R extends Route> = R extends { body: infer B extends z.ZodType }
	? z.input<B>
	: never;

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface CallInput<R extends Route> {
	params?: Record<string, string>;
	query?: QueryOf<R>;
	body?: BodyOf<R>;
}

/** A success response: the parsed `data` plus the envelope text exactly as the server sent it. */
export interface Reply<T> {
	data: T;
	raw: string;
}

/** HTTP/JSON client for the contract routes over the server's Unix socket. */
export class Client {
	constructor(
		readonly socketPath: string,
		readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
	) {}

	async call<R extends Route>(
		route: R,
		input: CallInput<R> = {},
	): Promise<Reply<z.output<R["response"]>>> {
		const path = buildPath(route.path, input.params) + queryString(input.query);
		const payload =
			input.body === undefined
				? undefined
				: route.contentType === "text/plain"
					? String(input.body)
					: JSON.stringify(input.body);
		const { status, text } = await this.send(
			route.method,
			path,
			payload,
			route.contentType ?? "application/json",
		);
		const json = parseJson(text);
		if (status !== 200) {
			const parsed = errorEnvelopeSchema.safeParse(json);
			if (parsed.success) {
				throw new ServerError(
					parsed.data.error.code,
					parsed.data.error.message,
				);
			}
			throw this.malformed(`HTTP ${status}: ${text}`);
		}
		if (typeof json !== "object" || json === null || !("data" in json)) {
			throw this.malformed(text);
		}
		return { data: json.data as z.output<R["response"]>, raw: text };
	}

	private malformed(text: string): UnreachableError {
		return new UnreachableError(
			`malformed response from ${this.socketPath}: ${text.trim().slice(0, 200)}`,
		);
	}

	private send(
		method: string,
		path: string,
		payload: string | undefined,
		contentType: string,
	): Promise<{ status: number; text: string }> {
		return new Promise((resolve, reject) => {
			const headers: Record<string, string | number> = {};
			if (payload !== undefined) {
				headers["content-type"] = contentType;
				headers["content-length"] = Buffer.byteLength(payload);
			}
			const req = request(
				{ socketPath: this.socketPath, path, method, headers },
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
			req.setTimeout(this.timeoutMs, () => {
				req.destroy(
					new UnreachableError(
						`uruk-server did not respond within ${this.timeoutMs / 1000}s at ${this.socketPath}`,
					),
				);
			});
			req.on("error", (err) => reject(this.unreachable(err)));
			req.end(payload);
		});
	}

	/** Every transport failure is exit 3; the reason stays in the message. */
	private unreachable(err: NodeJS.ErrnoException): UnreachableError {
		if (err instanceof UnreachableError) return err;
		if (err.code === "ENOENT" || err.code === "ECONNREFUSED") {
			return new UnreachableError(
				`uruk-server not running at ${this.socketPath}; start it with \`uruk server\``,
			);
		}
		return new UnreachableError(
			`uruk-server not reachable at ${this.socketPath}: ${err.message}`,
		);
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
