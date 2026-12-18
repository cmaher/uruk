import type { IncomingMessage } from "node:http";
import { UrukError } from "@uruk/core";
import type { MiddlewareHandler } from "hono";
import { isLoopbackHost } from "./config.js";

/**
 * Requests over the Unix socket carry `transport: "socket"`; every other
 * request is a TCP request, whose `incoming` @hono/node-server supplies.
 */
export interface AppEnv {
	Bindings: { transport?: "socket"; incoming?: IncomingMessage };
}

/** The `env` the socket listener passes to `app.fetch`. */
export const SOCKET_ENV: AppEnv["Bindings"] = { transport: "socket" };

/**
 * Hardening headers on every TCP response: only same-origin scripts, no
 * framing, no sniffing, no referrer.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"X-Content-Type-Options": "nosniff",
	"Content-Security-Policy":
		"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
	"Referrer-Policy": "no-referrer",
	"X-Frame-Options": "DENY",
};

/**
 * uruk has no authentication; exposure is controlled by binding. Over TCP this
 * guard stops a web page the user visits from reaching the API, without any
 * credential:
 * - the Host must name this server at the listening port: a loopback name, or
 *   a tailnet `*.ts.net` name from `tailscale serve` (also portless, the 443
 *   form). This stops DNS rebinding.
 * - a non-GET `/api` request must not have a CORS-safelisted Content-Type
 *   (`SIMPLE_TYPES`), nor a body without one: those are what a cross-site page
 *   can send without a preflight, which is never approved.
 * - its `Origin`, when present, must match the Host, or be the tailnet name
 *   when the Host is loopback (`tailscale serve` rewriting the Host). Browsers
 *   send an Origin on every cross-site non-GET, so this stops cross-site writes.
 * Socket requests skip it. Every TCP response carries `SECURITY_HEADERS`.
 */
export const requestGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
	if (c.env?.transport === "socket") return next();
	// Set before any response exists, so error and static responses carry them too.
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
		c.header(name, value);
	}
	const header = c.req.header("host");
	const localPort = c.env?.incoming?.socket.localPort;
	const host = header === undefined ? undefined : parseHost(header);
	if (host === undefined || !knownHost(host, localPort)) {
		throw new UrukError("forbidden", `unknown Host ${JSON.stringify(header)}`);
	}
	if (isApiPath(c.req.path) && !SAFE_METHODS.has(c.req.method)) {
		if (simpleBody(c.req.raw.headers)) {
			throw new UrukError(
				"forbidden",
				"a request body needs a Content-Type such as application/json; text/plain, form and untyped bodies are refused",
			);
		}
		const origin = c.req.header("origin");
		if (origin !== undefined && !allowedOrigin(origin, host, localPort)) {
			throw new UrukError(
				"forbidden",
				`cross-origin request from ${origin} refused`,
			);
		}
	}
	return next();
};

const SAFE_METHODS = new Set(["GET", "HEAD"]);

/** The Content-Types a cross-site page may send without a CORS preflight. */
const SIMPLE_TYPES = new Set([
	"text/plain",
	"application/x-www-form-urlencoded",
	"multipart/form-data",
]);

const TAILNET_NAME = /^([a-z0-9-]+\.)+ts\.net$/;

interface Host {
	/** Lowercase, IPv6 brackets removed. */
	name: string;
	port?: number;
}

function parseHost(header: string): Host | undefined {
	const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(header);
	if (!match?.[1]) return undefined;
	const name = match[1].toLowerCase().replace(/^\[(.*)\]$/, "$1");
	return match[2] === undefined ? { name } : { name, port: Number(match[2]) };
}

/** A loopback name at the listening port, or a tailnet name at it or portless. */
function knownHost(
	{ name, port }: Host,
	localPort: number | undefined,
): boolean {
	if (TAILNET_NAME.test(name)) return port === undefined || port === localPort;
	return isLoopbackHost(name) && (port ?? 80) === localPort;
}

/** A CORS-safelisted Content-Type, or a body with no Content-Type. */
function simpleBody(headers: Headers): boolean {
	const type = headers.get("content-type");
	if (type === null) {
		return (
			headers.has("transfer-encoding") ||
			Number(headers.get("content-length") ?? "0") !== 0
		);
	}
	return SIMPLE_TYPES.has(type.split(";", 1)[0]?.trim().toLowerCase() ?? "");
}

/**
 * The Origin's host equals the Host (scheme default ports omitted), or the
 * Host is loopback and the Origin is `https://<name>.ts.net`, portless or at
 * the listening port: `tailscale serve` may forward with a loopback Host.
 */
function allowedOrigin(
	origin: string,
	host: Host,
	localPort: number | undefined,
): boolean {
	if (!URL.canParse(origin)) return false;
	const url = new URL(origin);
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	const hostName = host.name.includes(":") ? `[${host.name}]` : host.name;
	const hostUrl = new URL(
		`${url.protocol}//${hostName}${host.port === undefined ? "" : `:${host.port}`}`,
	);
	if (hostUrl.host === url.host) return true;
	return (
		isLoopbackHost(host.name) &&
		url.protocol === "https:" &&
		TAILNET_NAME.test(url.hostname) &&
		(url.port === "" || url.port === String(localPort))
	);
}

export function isApiPath(path: string): boolean {
	return path === "/api" || path.startsWith("/api/");
}
