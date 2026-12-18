import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadConfig, type ServerConfig } from "./config.js";
import { SECURITY_HEADERS } from "./guard.js";
import { type RunningServer, startServer } from "./start.js";
import { socketGet } from "./testing.js";

let home: string;
let config: ServerConfig;
let server: RunningServer;
let url: string;
let port: string;

beforeEach(async () => {
	home = join(mkdtempSync(join(tmpdir(), "uruk-http-")), "home");
	const dist = join(home, "..", "dist");
	mkdirSync(join(dist, "assets"), { recursive: true });
	writeFileSync(join(dist, "index.html"), "<!doctype html><p>spa</p>");
	writeFileSync(join(dist, "assets", "index-abc.js"), "app()");
	config = { ...loadConfig({ URUK_HOME: home }), httpPort: 0 };
	server = await startServer(config, { handleSignals: false, webDist: dist });
	url = server.httpUrl ?? "";
	port = new URL(url).port;
});

afterEach(async () => {
	await server.close();
	rmSync(join(home, ".."), { recursive: true, force: true });
});

const overSocket = (path: string) => socketGet(server.socketPath, path);

interface Raw {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

/** A raw TCP request: fetch won't send an arbitrary Host. */
function raw(
	path: string,
	init: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
	} = {},
): Promise<Raw> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				hostname: "127.0.0.1",
				port,
				path,
				method: init.method ?? "GET",
				headers: init.headers ?? {},
				agent: false,
			},
			(res) => {
				let body = "";
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () =>
					resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
				);
			},
		);
		req.on("error", reject);
		req.end(init.body);
	});
}

const newKey = () => `p${Math.random().toString(36).slice(2, 8)}`;

/** POST /api/projects with a JSON body unless `headers` says otherwise. */
const createProject = (headers: Record<string, string> = {}) =>
	raw("/api/projects", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ key: newKey() }),
	});

const code = (res: Raw) =>
	(JSON.parse(res.body) as { error?: { code: string } }).error?.code;

test("TCP /api needs no credentials: both listeners serve the same app", async () => {
	expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
	expect(await overSocket("/api/health")).toMatchObject({
		status: 200,
		body: JSON.stringify({ data: { status: "ok" } }),
	});
	const res = await fetch(`${url}/api/health`);
	expect(await res.json()).toEqual({ data: { status: "ok" } });
	const unknown = await fetch(`${url}/api/nope`);
	expect(unknown.status).toBe(404);
	expect(await unknown.json()).toMatchObject({ error: { code: "not_found" } });
	// What a CLI in remote mode sends: plain fetch, JSON body, no Origin.
	const created = await fetch(`${url}/api/projects`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ key: newKey() }),
	});
	expect(created.status).toBe(200);
});

test("no token file or other credential is ever created in URUK_HOME", () => {
	const files = readdirSync(home);
	expect(files).not.toContain("token");
	for (const file of files) expect(file).toMatch(/^(server\.sock|uruk\.db)/);
});

test.each([
	"127.0.0.1:PORT",
	"localhost:PORT",
	"LOCALHOST:PORT",
	"laptop.tail1234.ts.net",
	"laptop.tail1234.ts.net:PORT",
])("Host %s is served", async (host) => {
	const res = await raw("/api/health", {
		headers: { host: host.replace("PORT", port) },
	});
	expect(res.status).toBe(200);
});

test.each([
	"evil.example:PORT",
	"evil.example",
	"127.0.0.1",
	"127.0.0.1:1",
	"localhost:1",
	"ts.net",
	"laptop.tail1234.ts.net:1",
	"laptop.tail1234.ts.net:443",
	"evil.ts.net.example.com:PORT",
])(
	"Host %s (DNS rebinding, another port) is a 403 on every path",
	async (host) => {
		for (const path of ["/api/health", "/"]) {
			const res = await raw(path, {
				headers: { host: host.replace("PORT", port) },
			});
			expect(res.status).toBe(403);
			expect(code(res)).toBe("forbidden");
		}
	},
);

test("a same-origin JSON POST works, with or without Origin", async () => {
	expect((await createProject()).status).toBe(200);
	expect((await createProject({ origin: url })).status).toBe(200);
	expect(
		(
			await createProject({
				origin: `http://localhost:${port}`,
				host: `localhost:${port}`,
			})
		).status,
	).toBe(200);
	// Through `tailscale serve` with the Host preserved: https on the tailnet name.
	expect(
		(
			await createProject({
				origin: "https://laptop.tail1234.ts.net",
				host: "laptop.tail1234.ts.net",
			})
		).status,
	).toBe(200);
});

test.each([
	"https://laptop.tail1234.ts.net",
	"https://laptop.tail1234.ts.net:PORT",
])(
	"through `tailscale serve` with a loopback Host, Origin %s is allowed",
	async (origin) => {
		const res = await createProject({ origin: origin.replace("PORT", port) });
		expect(res.status).toBe(200);
	},
);

test.each([
	"http://evil.example",
	"null",
	`http://localhost:${"PORT"}`,
	"http://127.0.0.1:1",
	"http://laptop.tail1234.ts.net",
	"https://laptop.tail1234.ts.net:1",
	"https://ts.net",
	"https://laptop.tail1234.ts.net.evil.example",
])("a POST from Origin %s is a 403", async (origin) => {
	const res = await createProject({ origin: origin.replace("PORT", port) });
	expect(res.status).toBe(403);
	expect(code(res)).toBe("forbidden");
});

test.each([
	"text/plain",
	"text/plain;charset=UTF-8",
	"application/x-www-form-urlencoded",
	"multipart/form-data; boundary=x",
])(
	"a cross-site simple POST (%s) is a 403 even without Origin",
	async (type) => {
		const res = await createProject({ "content-type": type });
		expect(res.status).toBe(403);
		expect(code(res)).toBe("forbidden");
	},
);

test("a non-safelisted type such as application/x-ndjson passes the guard", async () => {
	const res = await createProject({ "content-type": "application/x-ndjson" });
	expect(res.status).toBe(200);
});

test("a body without Content-Type is a 403; no body at all passes the guard", async () => {
	const untyped = await raw("/api/projects", {
		method: "POST",
		headers: { "content-length": "16" },
		body: '{"key":"abcdef"}',
	});
	expect(untyped.status).toBe(403);
	// Bodyless mutations (delete, add-link) send no Content-Type; this one
	// reaches validation.
	const empty = await raw("/api/projects", { method: "POST" });
	expect(code(empty)).toBe("invalid_argument");
});

test("socket requests skip the guard", async () => {
	const res = await overSocket("/api/health");
	expect(res.headers["content-security-policy"]).toBeUndefined();
});

test.each(["/", "/login", "/t/uruk-1", "/assets/index-abc.js"])(
	"the SPA shell %s is served over TCP",
	async (path) => {
		const res = await fetch(url + path);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain(
			path.startsWith("/assets/") ? "app()" : "spa",
		);
	},
);

test.each([
	["shell", "/", {}],
	["asset", "/assets/index-abc.js", {}],
	["api", "/api/health", {}],
	["404", "/api/nope", {}],
	["403", "/api/health", { host: "evil.example" }],
] as const)(
	"TCP %s responses carry the hardening headers and no cookie",
	async (_, path, headers) => {
		const res = await raw(path, { headers });
		expect(
			Object.fromEntries(
				Object.keys(SECURITY_HEADERS).map((h) => [
					h,
					res.headers[h.toLowerCase()],
				]),
			),
		).toEqual(SECURITY_HEADERS);
		expect(res.headers["set-cookie"]).toBeUndefined();
	},
);

test("raw traversal paths over TCP never leave the web dist", async () => {
	for (const path of [
		"/../../../../etc/passwd",
		"/assets/../../../package.json",
	]) {
		const body = await new Promise<string>((resolve, reject) => {
			const { hostname, port } = new URL(url);
			request({ hostname, port, path }, (res) => {
				let text = "";
				res.on("data", (chunk) => {
					text += chunk;
				});
				res.on("end", () => resolve(text));
			})
				.on("error", reject)
				.end();
		});
		expect(body).not.toContain("root:");
		expect(body).not.toContain('"name"');
	}
});

test("a taken port fails startup naming the port and http_port", async () => {
	const blocker = createServer();
	await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
	const { port } = blocker.address() as { port: number };
	const otherHome = join(home, "..", "other");
	const other = { ...loadConfig({ URUK_HOME: otherHome }), httpPort: port };
	try {
		await expect(startServer(other, { handleSignals: false })).rejects.toThrow(
			`port ${port} on 127.0.0.1 is already in use; set a free http_port in ${join(otherHome, "config.toml")}`,
		);
	} finally {
		blocker.close();
	}
	// The failed start released the socket and lock: a retry without TCP works.
	const retry = await startServer(
		{ ...other, httpPort: undefined },
		{ handleSignals: false },
	);
	await retry.close();
});

test("startServer refuses a non-loopback httpHost even if config was built by hand", async () => {
	const otherHome = join(home, "..", "wide");
	await expect(
		startServer(
			{
				...loadConfig({ URUK_HOME: otherHome }),
				httpPort: 0,
				httpHost: "0.0.0.0",
			},
			{ handleSignals: false },
		),
	).rejects.toThrow("http_host 0.0.0.0 is not a loopback address");
});
