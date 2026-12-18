import type { ServerConfig } from "@uruk/server/config";
import type { Command } from "commander";
import { exec } from "../bin.js";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { emitLocal } from "../output.js";
import { localConfig } from "../remote.js";
import { findTailscale, serveState, tailnetPort } from "../tailnet.js";

interface Links {
	local: string;
	tailnet?: string;
}

export function registerWeb(program: Command, ctx: Ctx): void {
	program
		.command("web")
		.description(
			"Print the web UI URL (and the tailnet one when `make tailnet` set it up)",
		)
		.option("--open", "open the local URL in the browser")
		.action(async (opts: { open?: true }) => {
			const config = localConfig(ctx.target());
			if (config.httpPort === undefined) {
				throw new UsageError(
					"http_port is not set in config.toml; set it and restart uruk-server to serve the web UI",
				);
			}
			const host = config.httpHost.includes(":")
				? `[${config.httpHost}]`
				: config.httpHost;
			const links: Links = {
				local: `http://${host}:${config.httpPort}/`,
			};
			const text = ctx.format() === "text";
			// The local link never waits on tailscale.
			if (text) process.stdout.write(`local:   ${links.local}\n`);
			const tailnet = await tailnetUrl(config);
			if (tailnet !== undefined) links.tailnet = `${tailnet}/`;
			if (text && links.tailnet) {
				process.stdout.write(`tailnet: ${links.tailnet}\n`);
			}
			if (!text) emitLocal("json", links, () => "");
			if (opts.open) await openUrl(links.local);
		});
}

/**
 * The tailnet origin when uruk's own serve handler is installed. A failing
 * tailscale only costs the tailnet URL: it is reported, the local one still prints.
 */
async function tailnetUrl(config: ServerConfig): Promise<string | undefined> {
	const bin = findTailscale();
	if (bin === undefined) return undefined;
	try {
		const state = await serveState(bin, tailnetPort(config));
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
	await exec(opener, [url], { label: opener });
}
