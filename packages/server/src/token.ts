import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

/** Shortest token accepted from the token file (base64url of 32 bytes is 43). */
const MIN_TOKEN_LENGTH = 32;

/**
 * Creates the token file (32 random bytes, base64url, mode 0600) if missing;
 * an existing file is tightened to 0600 and must hold a valid token.
 */
export function ensureToken(path: string): void {
	if (existsSync(path)) {
		chmodSync(path, 0o600);
		readToken(path);
		return;
	}
	writeFileSync(path, `${randomBytes(32).toString("base64url")}\n`, {
		mode: 0o600,
		flag: "wx",
	});
	chmodSync(path, 0o600);
}

/**
 * The current token. Read on every authenticated request, so rewriting the
 * file (rotation) takes effect immediately and invalidates every cookie.
 */
export function readToken(path: string): string {
	const token = readFileSync(path, "utf8").trim();
	if (token.length < MIN_TOKEN_LENGTH) {
		throw new Error(
			`token file ${path} holds fewer than ${MIN_TOKEN_LENGTH} characters`,
		);
	}
	return token;
}

/** The session cookie value for `token`: HMAC-SHA256(token, "session"), base64url. */
export function sessionValue(token: string): string {
	return createHmac("sha256", token).update("session").digest("base64url");
}

/** Constant-time string equality (hashing first hides length differences too). */
export function safeEqual(a: string, b: string): boolean {
	return timingSafeEqual(digest(a), digest(b));
}

function digest(value: string): Buffer {
	return createHash("sha256").update(value).digest();
}
