import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testManagers } from "@uruk/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "./app.js";
import { SOCKET_ENV } from "./auth.js";

let root: string;
let dist: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "uruk-static-"));
	dist = join(root, "dist");
	mkdirSync(join(dist, "assets"), { recursive: true });
	writeFileSync(join(dist, "index.html"), "<!doctype html><p>spa</p>");
	writeFileSync(join(dist, "assets", "index-abc123.js"), "console.log(1)");
	writeFileSync(join(dist, "favicon.svg"), "<svg/>");
	writeFileSync(join(root, "secret.txt"), "secret");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

async function request(path: string, webDist = dist): Promise<Response> {
	const app = createApp(testManagers(), {
		tokenPath: join(root, "no-token"),
		webDist,
	});
	return app.request(path, {}, SOCKET_ENV);
}

test("hashed assets are cached forever", async () => {
	const res = await request("/assets/index-abc123.js");
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("console.log(1)");
	expect(res.headers.get("cache-control")).toBe(
		"public, max-age=31536000, immutable",
	);
	expect(res.headers.get("content-type")).toContain("javascript");
});

test.each(["/", "/index.html"])(
	"%s is index.html with no-cache",
	async (path) => {
		const res = await request(path);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("spa");
		expect(res.headers.get("cache-control")).toBe("no-cache");
	},
);

test("other top-level files are served with no-cache", async () => {
	const res = await request("/favicon.svg");
	expect(await res.text()).toBe("<svg/>");
	expect(res.headers.get("cache-control")).toBe("no-cache");
});

test.each(["/t/uruk-1", "/v/3", "/roadmaps/R-1", "/settings"])(
	"SPA path %s falls back to index.html",
	async (path) => {
		const res = await request(path);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("spa");
		expect(res.headers.get("cache-control")).toBe("no-cache");
	},
);

test("a missing hashed asset is 404, not index.html", async () => {
	const res = await request("/assets/gone-123.js");
	expect(res.status).toBe(404);
	expect(res.headers.get("cache-control")).toBe("no-store");
});

test.each(["/api/nope", "/api", "/api/tickets/x/nope"])(
	"unknown %s is the 404 envelope",
	async (path) => {
		const res = await request(path);
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
	},
);

test.each([
	"/../secret.txt",
	"/assets/../../secret.txt",
	"/%2e%2e/secret.txt",
	"/assets/%2e%2e/%2e%2e/secret.txt",
	"/..%2fsecret.txt",
	"/assets/..%5c..%5csecret.txt",
	"//secret.txt",
])("traversal %s never leaves dist", async (path) => {
	const res = await request(path);
	expect(await res.text()).not.toContain("secret");
});

test("a missing build answers 503 telling the user to run make install", async () => {
	const res = await request("/", join(root, "missing"));
	expect(res.status).toBe(503);
	expect(await res.text()).toContain("make install");
	const api = await request("/api/health", join(root, "missing"));
	expect(api.status).toBe(200);
});
