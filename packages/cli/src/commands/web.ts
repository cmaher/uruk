import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { FailedError, UsageError } from "../errors.js";
import { emitLocal } from "../output.js";
import { localConfig } from "../remote.js";
import { findTailscale, serveState } from "../tailnet.js";
import { currentToken } from "./token.js";

const run = promisify(execFile);

interface Links {
	local: string;
	tailnet?: string;
}

export function registerWeb(program: Command, ctx: Ctx): void {
	program
		.command("web")
		.description(
			"Print the web UI login link (and the tailnet one when `make tailnet` set it up)",
		)
		.option("--open", "open the local link in the browser")
		.action(async (opts: { open?: true }) => {
			const config = localConfig(ctx.target(), "web");
			if (config.httpPort === undefined) {
				throw new UsageError(
					"http_port is not set in config.toml; set it and restart uruk-server to serve the web UI",
				);
			}
			// A fragment never reaches the server or its logs; the SPA reads it and keeps the token per origin.
			const login = `/login#token=${encodeURIComponent(currentToken(config.tokenPath))}`;
			const host = config.httpHost.includes(":")
				? `[${config.httpHost}]`
				: config.httpHost;
			const links: Links = {
				local: `http://${host}:${config.httpPort}${login}`,
			};
			const tailnet = await tailnetUrl(config.httpPort);
			if (tailnet !== undefined) links.tailnet = `${tailnet}${login}`;
			emitLocal(ctx.format(), links, (l) =>
				[
					`local:   ${l.local}`,
					...(l.tailnet ? [`tailnet: ${l.tailnet}`] : []),
				].join("\n"),
			);
			if (opts.open) await openUrl(links.local);
		});
}

/**
 * The tailnet origin when uruk's own serve handler is installed. A failing
 * tailscale only costs the tailnet link: it is reported, the local one still prints.
 */
async function tailnetUrl(port: number): Promise<string | undefined> {
	const bin = findTailscale();
	if (bin === undefined) return undefined;
	try {
		const state = await serveState(bin, port);
		return state.kind === "ours" ? state.url : undefined;
	} catch (err) {
		process.stderr.write(
			`warning: no tailnet link: ${(err as Error).message}\n`,
		);
		return undefined;
	}
}

async function openUrl(url: string): Promise<void> {
	const opener = process.platform === "darwin" ? "open" : "xdg-open";
	try {
		await run(opener, [url]);
	} catch (err) {
		throw new FailedError(
			`${opener} failed: ${(err as Error).message.replace(url, "<login link>")}`,
		);
	}
}
