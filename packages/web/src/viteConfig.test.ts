import type { ProxyOptions, UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import config from "../vite.config.js";

describe("vite dev server", () => {
	it("proxies /api without adding credentials of its own", () => {
		const resolved = (
			config as (env: { command: "serve"; mode: string }) => UserConfig
		)({ command: "serve", mode: "development" });
		const proxy = resolved.server?.proxy?.["^/api/"] as ProxyOptions;
		expect(proxy.target).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(proxy.configure).toBeUndefined();
		expect(proxy.headers).toBeUndefined();
	});
});
