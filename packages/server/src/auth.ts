import { UrukError } from "@uruk/core";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { readToken, safeEqual, sessionValue } from "./token.js";

/** Requests over the Unix socket carry this binding; every other request must authenticate. */
export interface AppEnv {
	Bindings: { transport?: "socket" };
}

/** The `env` the socket listener passes to `app.fetch`. */
export const SOCKET_ENV: AppEnv["Bindings"] = { transport: "socket" };

export const SESSION_COOKIE = "uruk_session";
const SESSION_MAX_AGE = 90 * 24 * 60 * 60;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface AuthOptions {
	/** Path of the token file, read on every authenticated request. */
	tokenPath: string;
}

/**
 * Fails closed: anything not tagged as coming over the socket needs the bearer
 * token (on `/api`) or the session cookie; `/login` is the only open path.
 * Cookie-authenticated mutations must also come from the same origin.
 */
export function authMiddleware(
	options: AuthOptions,
): MiddlewareHandler<AppEnv> {
	return async (c, next) => {
		if (c.env?.transport === "socket" || c.req.path === "/login") {
			return next();
		}
		const token = readToken(options.tokenPath);
		const api = isApiPath(c.req.path);
		const authorization = c.req.header("authorization");
		if (api && authorization !== undefined) {
			const bearer = /^Bearer (.+)$/.exec(authorization)?.[1];
			if (bearer === undefined || !safeEqual(bearer, token)) {
				throw new UrukError("unauthenticated", "invalid bearer token");
			}
			return next();
		}
		const cookie = getCookie(c, SESSION_COOKIE);
		if (cookie === undefined || !safeEqual(cookie, sessionValue(token))) {
			if (api) {
				throw new UrukError(
					"unauthenticated",
					"authentication required: send a bearer token or log in via `uruk web`",
				);
			}
			return c.redirect("/login", 302);
		}
		if (MUTATING.has(c.req.method) && !sameOrigin(c)) {
			throw new UrukError(
				"forbidden",
				"cross-origin request: Origin must match the request host",
			);
		}
		return next();
	};
}

/**
 * `GET /login?token=…` exchanges the token for the session cookie and
 * redirects to `/`; without a token it explains how to get the link.
 */
export function loginRoute(app: Hono<AppEnv>, options: AuthOptions): void {
	app.get("/login", (c) => {
		const given = c.req.query("token");
		if (given === undefined) return c.html(page(LOGIN_HELP));
		const token = readToken(options.tokenPath);
		if (!safeEqual(given, token)) {
			return c.html(page(`<h1>Invalid token</h1>${LOGIN_HELP}`), 401);
		}
		setCookie(c, SESSION_COOKIE, sessionValue(token), {
			httpOnly: true,
			sameSite: "Strict",
			path: "/",
			maxAge: SESSION_MAX_AGE,
			secure: viaHttps(c),
		});
		return c.redirect("/", 302);
	});
}

export function isApiPath(path: string): boolean {
	return path === "/api" || path.startsWith("/api/");
}

/** The tailscale proxy terminates TLS and reports it in X-Forwarded-Proto. */
function viaHttps(c: Context): boolean {
	return (
		c.req.header("x-forwarded-proto") === "https" ||
		new URL(c.req.url).protocol === "https:"
	);
}

function sameOrigin(c: Context): boolean {
	const origin = c.req.header("origin");
	const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
	// A missing, "null" or malformed Origin is never the same origin.
	if (origin === undefined || host === undefined || !URL.canParse(origin)) {
		return false;
	}
	return new URL(origin).host === host;
}

const LOGIN_HELP =
	"<p>Open the login link printed by <code>uruk web</code> on the machine running uruk-server.</p>";

export function page(body: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><title>uruk</title></head><body>${body}</body></html>`;
}
