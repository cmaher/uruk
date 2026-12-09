#!/usr/bin/env node
/**
 * `scripts/tailnet.sh on|off|status`: exposes uruk's TCP listener on the
 * tailnet with `tailscale serve` on HTTPS port `http_port`, never touching a
 * handler it did not install, another port, or the rest of the serve config.
 */
import { loadConfig } from "@uruk/server/config";
import { EXIT, FailedError, UsageError } from "./errors.js";
import {
	type Entry,
	findTailscale,
	proxyTarget,
	serveState,
	tailscale,
} from "./tailnet.js";

const USAGE = "usage: scripts/tailnet.sh on|off|status";

async function main(args: string[]): Promise<number> {
	const [action, ...rest] = args;
	if (rest.length > 0 || !["on", "off", "status"].includes(action ?? "")) {
		throw new UsageError(USAGE);
	}
	const port = httpPort();
	const bin = findTailscale();
	if (bin === undefined) {
		if (action === "status") return EXIT.ok;
		throw new FailedError(
			"tailscale CLI not found: put it on PATH or set TAILSCALE",
		);
	}
	const state = await serveState(bin, port);
	if (action === "status") {
		if (state.kind === "ours") print(state.url);
		return EXIT.ok;
	}
	if (state.kind === "foreign") throw refuse(port, state.entries);
	if (action === "on") {
		if (state.kind === "ours") {
			print(`already served: ${state.url}`);
			return EXIT.ok;
		}
		await tailscale(bin, [
			"serve",
			"--bg",
			`--https=${port}`,
			proxyTarget(port),
		]);
		const after = await serveState(bin, port);
		if (after.kind !== "ours") {
			throw new FailedError(
				`tailscale serve ran but HTTPS port ${port} does not show uruk's handler; check \`tailscale serve status\``,
			);
		}
		print(`serving ${after.url}`);
		return EXIT.ok;
	}
	if (state.kind === "free") {
		throw new FailedError(
			`refusing: HTTPS port ${port} has no uruk handler to remove`,
		);
	}
	await tailscale(bin, ["serve", `--https=${port}`, "off"]);
	print(`stopped serving ${state.url}`);
	return EXIT.ok;
}

/** `http_port` from `$URUK_HOME/config.toml`; required. */
function httpPort(): number {
	let port: number | undefined;
	try {
		port = loadConfig().httpPort;
	} catch (err) {
		throw new UsageError((err as Error).message);
	}
	if (port === undefined) {
		throw new UsageError(
			"http_port is not set in config.toml; uruk has no TCP listener to expose",
		);
	}
	return port;
}

function refuse(port: number, entries: Entry[]): FailedError {
	const lines = entries.map((e) => `  ${e.where} = ${JSON.stringify(e.value)}`);
	return new FailedError(
		`refusing: HTTPS port ${port} is already served by something other than uruk; leaving it unchanged:\n${lines.join("\n")}`,
	);
}

function print(line: string): void {
	process.stdout.write(`${line}\n`);
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(err: unknown) => {
		process.stderr.write(
			`tailnet: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exitCode = err instanceof UsageError ? EXIT.usage : EXIT.server;
	},
);
