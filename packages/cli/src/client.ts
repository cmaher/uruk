import {
	type CallInput,
	errorEnvelopeSchema,
	type Route,
	routeUrl,
} from "@uruk/contract";
import type { z } from "zod";
import { ServerError, UnreachableError } from "./errors.js";
import type { Transport } from "./transport.js";

export const DEFAULT_TIMEOUT_MS = 30_000;

/** A success response: the parsed `data` plus the envelope text exactly as the server sent it. */
export interface Reply<T> {
	data: T;
	raw: string;
}

/** HTTP/JSON client for the contract routes, over the local socket or a remote URL. */
export class Client {
	constructor(
		readonly transport: Transport,
		readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
	) {}

	/** The same server with a different timeout. */
	withTimeout(timeoutMs: number): Client {
		return new Client(this.transport, timeoutMs);
	}

	async call<R extends Route>(
		route: R,
		input: CallInput<R> = {},
	): Promise<Reply<z.output<R["response"]>>> {
		const path = routeUrl(route, input);
		const payload =
			input.body === undefined
				? undefined
				: route.contentType === "application/x-ndjson"
					? String(input.body)
					: JSON.stringify(input.body);
		const { status, text } = await this.transport.send(
			{
				method: route.method,
				path,
				payload,
				contentType: route.contentType ?? "application/json",
			},
			this.timeoutMs,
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
			`malformed response from ${this.transport.label}: ${text.trim().slice(0, 200)}`,
		);
	}
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
