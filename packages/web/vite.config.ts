import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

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

/**
 * `/api` to the local server, presented as same-origin to it: its
 * drive-by guard wants Host to be the server's own address and any Origin
 * to match it, so both are rewritten from the dev origin to the target.
 */
export function devProxy(target: string): ProxyOptions {
	return {
		target,
		changeOrigin: true,
		configure: (proxy) => {
			proxy.on("proxyReq", (req) => {
				if (req.getHeader("origin") !== undefined) {
					req.setHeader("origin", target);
				}
			});
		},
	};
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
					proxy: { "^/api/": devProxy(`http://127.0.0.1:${httpPort()}`) },
				}
			: {},
}));
