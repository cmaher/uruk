import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ServerConfig } from "@uruk/server/config";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { FailedError, UsageError } from "../errors.js";
import { emitLocal } from "../output.js";
import { localConfig } from "../remote.js";
import { findTailscale, serveState, tailnetPort } from "../tailnet.js";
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
			const text = ctx.format() === "text";
			// The local link never waits on tailscale.
			if (text) process.stdout.write(`local:   ${links.local}\n`);
			const tailnet = await tailnetUrl(config);
			if (tailnet !== undefined) links.tailnet = `${tailnet}${login}`;
			if (text && links.tailnet) {
				process.stdout.write(`tailnet: ${links.tailnet}\n`);
			}
			if (!text) emitLocal("json", links, () => "");
			if (opts.open) await openUrl(config.home, links.local);
		});
}

/**
 * The tailnet origin when uruk's own serve handler is installed. A failing
 * tailscale only costs the tailnet link: it is reported, the local one still prints.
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

/** Login redirect files older than this are deleted on the next `--open`. */
const STALE_LOGIN_MS = 60_000;

/**
 * Opens `url` without putting it (and its token) in any process's argv: the
 * opener gets a 0600 HTML file in `$URUK_HOME/tmp` (0700) that redirects to
 * it. The browser may read the file well after the opener returns, so it is
 * left in place and removed by a later `--open` once stale.
 */
async function openUrl(home: string, url: string): Promise<void> {
	const dir = join(home, "tmp");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	removeStaleLogins(dir);
	const file = join(dir, `login-${randomBytes(9).toString("base64url")}.html`);
	// JSON with `<` escaped is a safe JS string literal inside <script>.
	const target = JSON.stringify(url).replaceAll("<", "\\u003c");
	writeFileSync(
		file,
		`<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>uruk</title><script>location.replace(${target})</script>\n`,
		{ mode: 0o600, flag: "wx" },
	);
	const opener = process.platform === "darwin" ? "open" : "xdg-open";
	try {
		await run(opener, [file]);
	} catch (err) {
		rmSync(file, { force: true });
		throw new FailedError(`${opener} failed: ${(err as Error).message}`);
	}
}

function removeStaleLogins(dir: string): void {
	const cutoff = Date.now() - STALE_LOGIN_MS;
	for (const name of readdirSync(dir)) {
		if (!/^login-[\w-]+\.html$/.test(name)) continue;
		const path = join(dir, name);
		if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true });
	}
}
