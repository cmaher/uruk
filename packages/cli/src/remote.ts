import { join } from "node:path";
import { loadConfig, type ServerConfig } from "@uruk/server/config";
import { UsageError } from "./errors.js";

export interface Remote {
	/** An http(s) origin, no trailing slash. */
	url: string;
}

/** Where the CLI's requests go: the local server's socket, or a remote server. */
export type Target =
	| { kind: "local"; config: ServerConfig }
	| { kind: "remote"; remote: Remote; wakeIdle: boolean };

/** `[agents] wake_idle` from config.toml (default true), whichever server the CLI talks to. */
export function wakeIdle(target: Target): boolean {
	return target.kind === "local" ? target.config.wakeIdle : target.wakeIdle;
}

/** `URUK_URL` wins; otherwise `[remote] url` in config.toml. uruk has no authentication. */
export function resolveTarget(env: NodeJS.ProcessEnv = process.env): Target {
	const config = loadConfig(env);
	const path = join(config.home, "config.toml");
	if (config.remote !== undefined && Object.hasOwn(config.remote, "token")) {
		throw new UsageError(
			`[remote] token in ${path}: authentication was removed from uruk; delete \`token\``,
		);
	}
	if (env.URUK_URL) {
		return {
			kind: "remote",
			remote: validRemote(env.URUK_URL, "URUK_URL"),
			wakeIdle: config.wakeIdle,
		};
	}
	if (config.remote === undefined) return { kind: "local", config };
	return {
		kind: "remote",
		remote: validRemote(config.remote.url, `[remote] url in ${path}`),
		wakeIdle: config.wakeIdle,
	};
}

/** The local config; main's `isLocalOnly` check refuses local-only commands in remote mode before they run. */
export function localConfig(target: Target): ServerConfig {
	if (target.kind === "local") return target.config;
	throw new Error("a local-only command ran in remote mode");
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
];

export function isLocalOnly(path: string): boolean {
	return LOCAL_ONLY.some((p) => path === p || path.startsWith(`${p} `));
}

/** The URL must be a bare http(s) origin. */
function validRemote(url: string, source: string): Remote {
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
	return { url: parsed.origin };
}
