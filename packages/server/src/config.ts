import { existsSync, readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse, TomlError } from "smol-toml";
import { z } from "zod";

export interface ServerConfig {
	/** `$URUK_HOME`, default `~/.uruk`; created with mode 0700. */
	home: string;
	socketPath: string;
	dbPath: string;
	/** TCP port for the web UI and remote API; absent = no TCP listener. 0 = ephemeral (tests). */
	httpPort?: number;
	/** Loopback address the TCP listener binds (`http_host`, default 127.0.0.1). */
	httpHost: string;
	/** `[remote]`: the CLI talks to this server instead of the local one; uruk-server ignores it. */
	remote?: { url: string };
	/** `[agents] wake_idle` (default true): the CLI wakes idle Rex sessions on new mail or queue work. */
	wakeIdle: boolean;
}

const configFile = z.strictObject({
	socket_path: z.string().min(1).optional(),
	db_path: z.string().min(1).optional(),
	http_port: z.int().min(1).max(65535).optional(),
	http_host: z.string().min(1).optional(),
	remote: z.strictObject({ url: z.string().min(1) }).optional(),
	agents: z.strictObject({ wake_idle: z.boolean().optional() }).optional(),
});

/**
 * Reads `$URUK_HOME/config.toml` (optional). Every key is optional; in paths `~/`
 * expands to the user's home and other relative paths resolve against
 * `$URUK_HOME`.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
	const home = resolve(env.URUK_HOME || join(homedir(), ".uruk"));
	const path = join(home, "config.toml");
	const file = existsSync(path) ? parseConfig(path) : {};
	const httpHost = file.http_host ?? "127.0.0.1";
	assertLoopback(httpHost);
	return {
		home,
		socketPath: configPath(home, file.socket_path ?? "server.sock"),
		dbPath: configPath(home, file.db_path ?? "uruk.db"),
		...(file.http_port === undefined ? {} : { httpPort: file.http_port }),
		httpHost,
		wakeIdle: file.agents?.wake_idle ?? true,
		...(file.remote === undefined ? {} : { remote: file.remote }),
	};
}

/**
 * The TCP listener only ever binds loopback (`localhost`, 127.0.0.0/8, ::1);
 * tailnet exposure goes through `tailscale serve`, never a wider bind.
 */
export function assertLoopback(host: string): void {
	if (!isLoopbackHost(host)) {
		throw new Error(
			`http_host ${host} is not a loopback address; uruk-server only binds 127.0.0.1, ::1 or localhost`,
		);
	}
}

/** `localhost`, `::1` or an IPv4 address in 127.0.0.0/8. */
export function isLoopbackHost(host: string): boolean {
	return (
		host === "localhost" ||
		host === "::1" ||
		(isIPv4(host) && host.startsWith("127."))
	);
}

/** `~/…` is under the user's home directory; other relative paths are under `home`. */
function configPath(home: string, value: string): string {
	if (value === "~" || value.startsWith("~/")) {
		return join(homedir(), value.slice(1));
	}
	return resolve(home, value);
}

function parseConfig(path: string): z.infer<typeof configFile> {
	const text = readFileSync(path, "utf8");
	let raw: unknown;
	try {
		raw = parse(text);
	} catch (err) {
		throw new Error(`invalid config ${path}: ${syntaxError(err)}`);
	}
	if (isRecord(raw) && isRecord(raw.remote) && "token" in raw.remote) {
		throw new Error(
			`invalid config ${path}: [remote] token: authentication was removed from uruk; delete \`token\``,
		);
	}
	const result = configFile.safeParse(raw);
	if (!result.success) {
		throw new Error(`invalid config ${path}: ${z.prettifyError(result.error)}`);
	}
	return result.data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/**
 * The TOML error's reason and position only, without the multi-line code
 * frame its message carries.
 */
function syntaxError(err: unknown): string {
	if (!(err instanceof TomlError)) return "not valid TOML";
	const reason = err.message
		.split("\n", 1)[0]
		?.replace(/^Invalid TOML document: /, "");
	return `${reason} at line ${err.line}, column ${err.column}`;
}
