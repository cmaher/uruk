import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { FailedError } from "./errors.js";

const run = promisify(execFile);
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
		return (await run(bin, args)).stdout;
	} catch (err) {
		const { stderr, message } = err as { stderr?: string; message: string };
		throw new FailedError(
			`tailscale ${args.join(" ")} failed: ${(stderr || message).trim()}`,
		);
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
