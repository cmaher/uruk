import { readFileSync } from "node:fs";
import type { ClientRequest } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const DEFAULT_HTTP_PORT = 7477;
const urukHome = process.env.URUK_HOME ?? join(homedir(), ".uruk");

/** `http_port` from `URUK_HTTP_PORT` or `~/.uruk/config.toml`, else the default. */
function httpPort(): number {
	const fromEnv = process.env.URUK_HTTP_PORT;
	if (fromEnv) return Number(fromEnv);
	let text = "";
	try {
		text = readFileSync(join(urukHome, "config.toml"), "utf8");
	} catch {
		return DEFAULT_HTTP_PORT;
	}
	const match = /^\s*http_port\s*=\s*(\d+)/m.exec(text);
	return match?.[1] ? Number(match[1]) : DEFAULT_HTTP_PORT;
}

let warnedNoToken = false;

/**
 * Dev convenience: adds the bearer from `$URUK_HOME/token` (read on every
 * request, so `uruk token rotate` needs no restart) unless the SPA already
 * sent its own (a stored `/login#token=` token wins).
 */
function addBearer(proxyReq: ClientRequest): void {
	if (proxyReq.getHeader("authorization")) return;
	const tokenPath = join(urukHome, "token");
	let token: string;
	try {
		token = readFileSync(tokenPath, "utf8").trim();
	} catch (err) {
		if (!warnedNoToken) {
			warnedNoToken = true;
			console.error(
				`[uruk dev proxy] no token at ${tokenPath} (${(err as Error).message}); /api requests will be 401 until uruk-server creates it`,
			);
		}
		return;
	}
	warnedNoToken = false;
	proxyReq.setHeader("authorization", `Bearer ${token}`);
}

export default defineConfig(({ command }) => ({
	plugins: [react(), tailwindcss()],
	// Bundle contract from source, so dev and build don't need its dist.
	resolve: {
		alias: {
			"@uruk/contract": fileURLToPath(
				new URL("../contract/src/index.ts", import.meta.url),
			),
		},
	},
	build: { outDir: "dist", emptyOutDir: true },
	server:
		command === "serve"
			? {
					proxy: {
						"^/api/": {
							target: `http://127.0.0.1:${httpPort()}`,
							configure: (proxy) => {
								proxy.on("proxyReq", addBearer);
							},
						},
					},
				}
			: {},
}));
