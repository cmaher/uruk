import { UrukError } from "@uruk/core";
import type { MiddlewareHandler } from "hono";
import { MIN_TOKEN_LENGTH, readToken, safeEqual } from "./token.js";

/** Requests over the Unix socket carry this binding; every other request is a TCP request. */
export interface AppEnv {
	Bindings: { transport?: "socket" };
}

/** The `env` the socket listener passes to `app.fetch`. */
export const SOCKET_ENV: AppEnv["Bindings"] = { transport: "socket" };

export interface AuthOptions {
	/** Path of the token file, read on every authenticated request. */
	tokenPath: string;
}

/**
 * Hardening headers on every TCP response. The SPA keeps the token in
 * localStorage, so script injection is the main risk: only same-origin
 * scripts, no framing, no sniffing, no referrer.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"X-Content-Type-Options": "nosniff",
	"Content-Security-Policy":
		"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
	"Referrer-Policy": "no-referrer",
	"X-Frame-Options": "DENY",
};

/**
 * Fails closed: every `/api` request not tagged as coming over the socket
 * needs `Authorization: Bearer <token>` (scheme case-insensitive). There are
 * no cookies, so a browser never sends credentials on its own and there is no
 * CSRF surface. Paths outside `/api` are the public SPA build and need no
 * token. TCP responses get `SECURITY_HEADERS`.
 */
export function authMiddleware(
	options: AuthOptions,
): MiddlewareHandler<AppEnv> {
	const token = tokenReader(options.tokenPath);
	return async (c, next) => {
		if (c.env?.transport === "socket") return next();
		// Set before any response exists, so error and static responses carry them too.
		for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
			c.header(name, value);
		}
		if (isApiPath(c.req.path)) {
			checkBearer(c.req.header("authorization"), token());
		}
		return next();
	};
}

/**
 * Reads the token file for a TCP request. A missing, unreadable or too-short
 * file is a server fault every client sees: a 500 naming the file and the fix
 * (never its content), logged once until the file reads cleanly again.
 */
function tokenReader(path: string): () => string {
	let reported = false;
	return () => {
		let token: string;
		try {
			token = readToken(path);
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code ?? "too short";
			const message = `token file ${path} is unreadable or shorter than ${MIN_TOKEN_LENGTH} characters (${code}); run \`uruk token rotate\``;
			if (!reported) {
				reported = true;
				console.error(`uruk-server: ${message}`);
			}
			throw new UrukError("internal", message);
		}
		reported = false;
		return token;
	};
}

function checkBearer(authorization: string | undefined, token: string): void {
	if (authorization === undefined) {
		throw new UrukError(
			"unauthenticated",
			"authentication required: send Authorization: Bearer <token> (see `uruk web`)",
		);
	}
	const bearer = /^bearer +(\S+) *$/i.exec(authorization)?.[1];
	if (bearer === undefined || !safeEqual(bearer, token)) {
		throw new UrukError("unauthenticated", "invalid bearer token");
	}
}

export function isApiPath(path: string): boolean {
	return path === "/api" || path.startsWith("/api/");
}

export function page(body: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><title>uruk</title></head><body>${body}</body></html>`;
}
