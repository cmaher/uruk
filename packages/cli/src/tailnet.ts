import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import type { ServerConfig } from "@uruk/server/config";
import { FailedError, UsageError } from "./errors.js";

/**
 * Accepted risk: the serve config is read, classified and then changed in
 * separate tailscale calls, so another process could change that port in
 * between (TOCTOU). tailscale offers no compare-and-set; the window is a few
 * milliseconds of the user's own `make tailnet` run.
 */

const run = promisify(execFile);
/** Every tailscale call; a hung daemon is a failure, not a hang. */
export const TAILSCALE_TIMEOUT_MS = 5_000;
const MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/**
 * What `tailscale serve` does with HTTPS port `port`: nothing, exactly uruk's
 * proxy, or anything else (which uruk must never touch).
 */
export type ServeState =
	| { kind: "free" }
	| { kind: "ours"; url: string }
	| { kind: "foreign"; entries: Entry[] };

export interface Entry {
	/** Where in `serve status --json` the entry sits, e.g. `Web["host:7477"]`. */
	where: string;
	value: unknown;
}

/**
 * The HTTPS port to serve on: `http_port`, which must be set and not 443
 * (the tailnet's default HTTPS port, never ours), with `http_host` exactly
 * 127.0.0.1 because the proxy target is fixed.
 */
export function tailnetPort(config: ServerConfig): number {
	const port = config.httpPort;
	if (port === undefined) {
		throw new UsageError(
			"http_port is not set in config.toml; uruk has no TCP listener to expose",
		);
	}
	if (port === 443) {
		throw new UsageError(
			"http_port 443 is the tailnet's default HTTPS port; uruk never serves on it, pick another http_port",
		);
	}
	if (config.httpHost !== "127.0.0.1") {
		throw new UsageError(
			`http_host is ${config.httpHost}; the tailnet proxy targets 127.0.0.1, so set http_host = "127.0.0.1" (or remove it)`,
		);
	}
	return port;
}

/** The one handler uruk installs: `/ → http://127.0.0.1:<port>`. */
export function proxyTarget(port: number): string {
	return `http://127.0.0.1:${port}`;
}

/**
 * Classifies `serve status --json` for `port`. Anything that mentions the port
 * (TCP, Web, AllowFunnel, foreground sessions, services) counts; only the
 * exact pair `TCP[port] = {HTTPS:true}` + `Web[host:port] = {Handlers:{"/":
 * {Proxy: target}}}` is ours. `null` is tailscale's empty config.
 */
export function classify(status: unknown, port: number): ServeState {
	if (status === null) return { kind: "free" };
	const entries = portEntries(status, port, "");
	if (entries.length === 0) return { kind: "free" };
	const tcp = entries.find((e) => e.where === `TCP["${port}"]`);
	const web = entries.filter((e) => e.where.startsWith("Web["));
	const ours =
		entries.length === 2 &&
		web.length === 1 &&
		isDeepStrictEqual(tcp?.value, { HTTPS: true }) &&
		isDeepStrictEqual(web[0]?.value, {
			Handlers: { "/": { Proxy: proxyTarget(port) } },
		});
	if (!ours) return { kind: "foreign", entries };
	const hostPort = (web[0] as Entry).where.slice('Web["'.length, -'"]'.length);
	return { kind: "ours", url: `https://${hostPort}` };
}

function portEntries(config: unknown, port: number, prefix: string): Entry[] {
	const cfg = record(config, prefix || "serve status");
	const out: Entry[] = [];
	const tcp = optionalRecord(cfg.TCP, `${prefix}TCP`);
	if (tcp && Object.hasOwn(tcp, String(port))) {
		out.push({ where: `${prefix}TCP["${port}"]`, value: tcp[String(port)] });
	}
	for (const field of ["Web", "AllowFunnel"]) {
		const map = optionalRecord(cfg[field], `${prefix}${field}`) ?? {};
		for (const [hostPort, value] of Object.entries(map)) {
			if (hostPort.slice(hostPort.lastIndexOf(":") + 1) === String(port)) {
				out.push({ where: `${prefix}${field}["${hostPort}"]`, value });
			}
		}
	}
	for (const field of ["Foreground", "Services"]) {
		const nested = optionalRecord(cfg[field], `${prefix}${field}`) ?? {};
		for (const [key, value] of Object.entries(nested)) {
			out.push(...portEntries(value, port, `${prefix}${field}["${key}"].`));
		}
	}
	return out;
}

function record(value: unknown, where: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new FailedError(
			`unexpected \`tailscale serve status --json\` shape at ${where}; refusing to touch serve config`,
		);
	}
	return value as Record<string, unknown>;
}

function optionalRecord(
	value: unknown,
	where: string,
): Record<string, unknown> | undefined {
	return value === undefined || value === null
		? undefined
		: record(value, where);
}

/** `$TAILSCALE`, else `tailscale` on PATH, else the macOS app's CLI; undefined if none. */
export function findTailscale(
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	if (env.TAILSCALE) return env.TAILSCALE;
	const candidates = (env.PATH ?? "")
		.split(delimiter)
		.filter(Boolean)
		.map((dir) => join(dir, "tailscale"));
	if (process.platform === "darwin") candidates.push(MAC_APP);
	return candidates.find(executable);
}

function executable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Runs the tailscale CLI (no shell); a failure is a `FailedError` with its stderr. */
export async function tailscale(bin: string, args: string[]): Promise<string> {
	try {
		return (await run(bin, args, { timeout: TAILSCALE_TIMEOUT_MS })).stdout;
	} catch (err) {
		const { stderr, message, killed } = err as {
			stderr?: string;
			message: string;
			killed?: boolean;
		};
		const reason = killed
			? `no answer within ${TAILSCALE_TIMEOUT_MS / 1000}s`
			: (stderr || message).trim();
		throw new FailedError(`tailscale ${args.join(" ")} failed: ${reason}`);
	}
}

/** Reads and classifies the current serve config for `port`. */
export async function serveState(
	bin: string,
	port: number,
): Promise<ServeState> {
	const text = await tailscale(bin, ["serve", "status", "--json"]);
	let status: unknown;
	try {
		status = JSON.parse(text);
	} catch {
		throw new FailedError(
			"`tailscale serve status --json` did not print JSON; refusing to touch serve config",
		);
	}
	return classify(status, port);
}
