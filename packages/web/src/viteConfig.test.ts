import { EventEmitter } from "node:events";
import type { ProxyOptions, UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import config from "../vite.config.js";

type Configure = (proxy: EventEmitter, options: ProxyOptions) => void;

describe("vite dev server", () => {
	const proxyOf = () =>
		(config as (env: { command: "serve"; mode: string }) => UserConfig)({
			command: "serve",
			mode: "development",
		}).server?.proxy?.["^/api/"] as ProxyOptions;

	it("proxies /api to the loopback server as its own origin, adding no headers", () => {
		const proxy = proxyOf();
		expect(proxy.target).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(proxy.changeOrigin).toBe(true);
		expect(proxy.headers).toBeUndefined();
	});

	it("rewrites a browser Origin to the target, and adds none", () => {
		const proxy = proxyOf();
		const emitter = new EventEmitter();
		(proxy.configure as unknown as Configure)(emitter, proxy);
		const request = (origin?: string) => {
			const headers = new Map<string, string>(
				origin ? [["origin", origin]] : [],
			);
			emitter.emit("proxyReq", {
				getHeader: (k: string) => headers.get(k),
				setHeader: (k: string, v: string) => headers.set(k, v),
			});
			return headers.get("origin");
		};
		expect(request("http://localhost:5173")).toBe(proxy.target);
		expect(request()).toBeUndefined();
	});
});
