import { statSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { loadConfig, type ServerConfig } from "@uruk/server/config";
import { UsageError } from "./errors.js";

export interface Remote {
	/** An http(s) origin, no trailing slash. */
	url: string;
	token: string;
}

/** Where the CLI's requests go: the local server's socket, or a remote server. */
export type Target =
	| { kind: "local"; config: ServerConfig }
	| { kind: "remote"; remote: Remote };

/**
 * `URUK_URL` + `URUK_TOKEN` (both or neither) win; otherwise `[remote]` in
 * config.toml, which must then be private to the user (no group/other bits).
 */
export function resolveTarget(env: NodeJS.ProcessEnv = process.env): Target {
	const config = loadConfig(env);
	// A token in config.toml must be private even when the env overrides it.
	if (config.remote !== undefined) assertPrivate(config.home);
	const { URUK_URL: url, URUK_TOKEN: token } = env;
	if (url || token) {
		if (!url || !token) {
			throw new UsageError(
				"remote mode needs both URUK_URL and URUK_TOKEN (or neither)",
			);
		}
		return { kind: "remote", remote: validRemote(url, token, "URUK_URL") };
	}
	if (config.remote === undefined) return { kind: "local", config };
	return {
		kind: "remote",
		remote: validRemote(
			config.remote.url,
			config.remote.token,
			`[remote] url in ${join(config.home, "config.toml")}`,
		),
	};
}

function assertPrivate(home: string): void {
	const path = join(home, "config.toml");
	if ((statSync(path).mode & 0o077) !== 0) {
		throw new UsageError(
			`${path} holds a [remote] token but is readable by others; run \`chmod 600 ${path}\``,
		);
	}
}

/** The local config, or a usage error naming `what` when remote mode is configured. */
export function localConfig(target: Target, what: string): ServerConfig {
	if (target.kind === "local") return target.config;
	throw new UsageError(
		`\`uruk ${what}\` works on this machine's uruk and is not available in remote mode (URUK_URL or [remote] in config.toml is set)`,
	);
}

/** Commands that read or write this machine's files, so remote mode refuses them. */
const LOCAL_ONLY = [
	"brain clone",
	"brain sections",
	"brain sync",
	"brain import-ur",
	"project init",
	"dream",
	"web",
	"token",
];

export function isLocalOnly(path: string): boolean {
	return LOCAL_ONLY.some((p) => path === p || path.startsWith(`${p} `));
}

/**
 * The URL must be a bare https origin, or http to a loopback host (plain http
 * elsewhere would send the token in the clear); the token is never echoed.
 */
function validRemote(url: string, token: string, source: string): Remote {
	const parsed = URL.canParse(url) ? new URL(url) : undefined;
	if (
		parsed === undefined ||
		(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
		parsed.username !== "" ||
		parsed.password !== "" ||
		parsed.pathname !== "/" ||
		parsed.search !== "" ||
		parsed.hash !== ""
	) {
		throw new UsageError(
			`${source} must be an http(s) origin such as https://host.example.ts.net:7477`,
		);
	}
	if (parsed.protocol === "http:" && !isLoopback(parsed.hostname)) {
		throw new UsageError(
			`${source} uses http:// to a non-loopback host, which would send the token in the clear; use https://`,
		);
	}
	if (!/^[\x21-\x7e]+$/.test(token)) {
		throw new UsageError(
			"the remote token must be printable ASCII without spaces",
		);
	}
	return { url: parsed.origin, token };
}

/** `localhost`, 127.0.0.0/8 or `[::1]` (URL hostnames keep IPv6 brackets). */
function isLoopback(hostname: string): boolean {
	return (
		hostname === "localhost" ||
		hostname === "[::1]" ||
		(isIPv4(hostname) && hostname.startsWith("127."))
	);
}
