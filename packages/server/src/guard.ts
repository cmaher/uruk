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
 * credential: the Host must name this server (loopback at the listening port,
 * or a tailnet `*.ts.net` name from `tailscale serve`), which stops DNS
 * rebinding; and a non-GET `/api` request must be JSON (a cross-site page
 * can't send that without a CORS preflight, which is never approved) or have
 * no body at all, and any `Origin` must match the Host, which stops
 * cross-site writes. Socket requests skip it. Every TCP response carries
 * `SECURITY_HEADERS`.
 */
export const requestGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
	if (c.env?.transport === "socket") return next();
	// Set before any response exists, so error and static responses carry them too.
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
		c.header(name, value);
	}
	const host = c.req.header("host");
	if (!knownHost(host, c.env?.incoming?.socket.localPort)) {
		throw new UrukError("forbidden", `unknown Host ${JSON.stringify(host)}`);
	}
	if (isApiPath(c.req.path) && !SAFE_METHODS.has(c.req.method)) {
		if (!jsonOrEmpty(c.req.raw.headers)) {
			throw new UrukError(
				"forbidden",
				"a request with a body must be Content-Type: application/json",
			);
		}
		const origin = c.req.header("origin");
		if (origin !== undefined && !sameOrigin(origin, host)) {
			throw new UrukError(
				"forbidden",
				`cross-origin request from ${origin} refused`,
			);
		}
	}
	return next();
};

const SAFE_METHODS = new Set(["GET", "HEAD"]);

/** A loopback name at the listening port, or any port on a `*.ts.net` name. */
function knownHost(
	host: string | undefined,
	localPort: number | undefined,
): host is string {
	const parsed = host === undefined ? undefined : parseHost(host);
	if (parsed === undefined) return false;
	if (/^([a-z0-9-]+\.)+ts\.net$/.test(parsed.hostname)) return true;
	const name = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
	return isLoopbackHost(name) && Number(parsed.port || "80") === localPort;
}

function parseHost(host: string): URL | undefined {
	if (/[/?#@\\\s]/.test(host)) return undefined;
	return URL.canParse(`http://${host}`) ? new URL(`http://${host}`) : undefined;
}

/** `application/json` (any parameters), or no body and no Content-Type. */
function jsonOrEmpty(headers: Headers): boolean {
	const type = headers.get("content-type");
	if (type === null) {
		return (
			!headers.has("transfer-encoding") &&
			Number(headers.get("content-length") ?? "0") === 0
		);
	}
	return type.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

/** The Origin's host (its scheme's default port omitted) equals the Host. */
function sameOrigin(origin: string, host: string): boolean {
	if (!URL.canParse(origin)) return false;
	const { protocol, host: originHost } = new URL(origin);
	if (protocol !== "http:" && protocol !== "https:") return false;
	if (!URL.canParse(`${protocol}//${host}`)) return false;
	return new URL(`${protocol}//${host}`).host === originHost;
}

export function isApiPath(path: string): boolean {
	return path === "/api" || path.startsWith("/api/");
}
