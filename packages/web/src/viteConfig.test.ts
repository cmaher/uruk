import { EventEmitter } from "node:events";
import type { ProxyOptions, UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import config from "../vite.config.js";

type Configure = (proxy: EventEmitter, options: ProxyOptions) => void;

describe("vite dev server", () => {
	const serve = () =>
		(config as (env: { command: "serve"; mode: string }) => UserConfig)({
			command: "serve",
			mode: "development",
		}).server;
	const proxyOf = () => serve()?.proxy?.["^/api/"] as ProxyOptions;

	it("proxies /api to the loopback server as its own origin, adding no headers", () => {
		const proxy = proxyOf();
		expect(proxy.target).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(proxy.changeOrigin).toBe(true);
		expect(proxy.headers).toBeUndefined();
	});

	it("sends no CORS headers", () => {
		expect(serve()?.cors).toBe(false);
	});

	it("rewrites only the dev server's own Origin; any other passes unchanged", () => {
		const proxy = proxyOf();
		const emitter = new EventEmitter();
		(proxy.configure as unknown as Configure)(emitter, proxy);
		const request = (host: string, origin?: string) => {
			const headers = new Map<string, string>(
				origin ? [["origin", origin]] : [],
			);
			emitter.emit(
				"proxyReq",
				{
					getHeader: (k: string) => headers.get(k),
					setHeader: (k: string, v: string) => headers.set(k, v),
				},
				{ headers: { host } },
			);
			return headers.get("origin");
		};
		expect(request("localhost:5173", "http://localhost:5173")).toBe(
			proxy.target,
		);
		expect(request("localhost:5173", "https://evil.example")).toBe(
			"https://evil.example",
		);
		expect(request("localhost:5173", "http://localhost:5174")).toBe(
			"http://localhost:5174",
		);
		expect(request("localhost:5173", "null")).toBe("null");
		expect(request("localhost:5173")).toBeUndefined();
	});
});
