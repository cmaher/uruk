import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadConfig, type ServerConfig } from "./config.js";
import { type RunningServer, startServer } from "./start.js";
import { sessionValue } from "./token.js";

let home: string;
let config: ServerConfig;
let server: RunningServer;
let url: string;
let token: string;

beforeEach(async () => {
	home = join(mkdtempSync(join(tmpdir(), "uruk-http-")), "home");
	config = { ...loadConfig({ URUK_HOME: home }), httpPort: 0 };
	server = await startServer(config, { handleSignals: false });
	url = server.httpUrl ?? "";
	token = readFileSync(config.tokenPath, "utf8").trim();
});

afterEach(async () => {
	await server.close();
	rmSync(join(home, ".."), { recursive: true, force: true });
});

function overSocket(path: string): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		request({ socketPath: server.socketPath, path }, (res) => {
			let body = "";
			res.on("data", (chunk) => {
				body += chunk;
			});
			res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
		})
			.on("error", reject)
			.end();
	});
}

function call(path: string, init: RequestInit = {}): Promise<Response> {
	return fetch(url + path, { redirect: "manual", ...init });
}

async function login(headers: Record<string, string> = {}): Promise<string> {
	const res = await call(`/login?token=${encodeURIComponent(token)}`, {
		headers,
	});
	expect(res.status).toBe(302);
	expect(res.headers.get("location")).toBe("/");
	return res.headers.get("set-cookie") ?? "";
}

function cookieHeader(setCookie: string): string {
	return setCookie.split(";")[0] ?? "";
}

const createProject = (headers: Record<string, string>) =>
	call("/api/projects", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ key: `p${Math.random().toString(36).slice(2, 8)}` }),
	});

test("the token file is 32 random bytes base64url, mode 0600", () => {
	expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(statSync(config.tokenPath).mode & 0o777).toBe(0o600);
	expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
});

test("both listeners serve the same app; only the socket skips auth", async () => {
	expect(await overSocket("/api/health")).toEqual({
		status: 200,
		body: JSON.stringify({ data: { status: "ok" } }),
	});
	const res = await call("/api/health", {
		headers: { authorization: `Bearer ${token}` },
	});
	expect(await res.json()).toEqual({ data: { status: "ok" } });
});

test("TCP without credentials: /api is a 401 envelope, HTML redirects to /login", async () => {
	const api = await call("/api/health");
	expect(api.status).toBe(401);
	expect(await api.json()).toMatchObject({
		error: { code: "unauthenticated" },
	});
	for (const path of ["/", "/t/uruk-1", "/assets/x.js"]) {
		const page = await call(path);
		expect(page.status).toBe(302);
		expect(page.headers.get("location")).toBe("/login");
	}
	const help = await call("/login");
	expect(help.status).toBe(200);
	expect(await help.text()).toContain("uruk web");
});

test.each(["Bearer wrong", "Bearer ", "Basic abc", "bearer x"])(
	"authorization %j is a 401",
	async (authorization) => {
		const res = await call("/api/health", { headers: { authorization } });
		expect(res.status).toBe(401);
	},
);

test("a bad login token is a 401 page and sets no cookie", async () => {
	const res = await call("/login?token=nope");
	expect(res.status).toBe(401);
	expect(res.headers.get("set-cookie")).toBeNull();
	expect(await res.text()).toContain("Invalid token");
});

test("/login sets the session cookie; Secure only behind https", async () => {
	const plain = await login();
	expect(cookieHeader(plain)).toBe(`uruk_session=${sessionValue(token)}`);
	expect(plain).toContain("Max-Age=7776000");
	expect(plain).toContain("Path=/");
	expect(plain).toContain("HttpOnly");
	expect(plain).toContain("SameSite=Strict");
	expect(plain).not.toContain("Secure");
	const secure = await login({ "x-forwarded-proto": "https" });
	expect(secure).toContain("Secure");
});

test("the cookie authenticates reads", async () => {
	const cookie = cookieHeader(await login());
	const res = await call("/api/projects", { headers: { cookie } });
	expect(await res.json()).toEqual({ data: [] });
	const forged = await call("/api/projects", {
		headers: { cookie: "uruk_session=forged" },
	});
	expect(forged.status).toBe(401);
});

test("cookie mutations need a same-origin Origin; bearer does not", async () => {
	const cookie = cookieHeader(await login());
	const host = new URL(url).host;
	for (const origin of [undefined, "http://evil.example", "null"]) {
		const res = await createProject({
			cookie,
			...(origin ? { origin } : {}),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ error: { code: "forbidden" } });
	}
	expect(
		(await createProject({ cookie, origin: `http://${host}` })).status,
	).toBe(200);
	// Behind tailscale serve: the proxy's X-Forwarded-Host is the origin host.
	const tailnet = "mini.example.ts.net:7477";
	const proxied = await createProject({
		cookie,
		origin: `https://${tailnet}`,
		"x-forwarded-host": tailnet,
	});
	expect(proxied.status).toBe(200);
	const bearer = await createProject({ authorization: `Bearer ${token}` });
	expect(bearer.status).toBe(200);
});

test("rewriting the token file invalidates the cookie and old token", async () => {
	const cookie = cookieHeader(await login());
	const rotated = "r".repeat(43);
	writeFileSync(config.tokenPath, `${rotated}\n`);
	expect((await call("/api/health", { headers: { cookie } })).status).toBe(401);
	expect(
		(
			await call("/api/health", {
				headers: { authorization: `Bearer ${token}` },
			})
		).status,
	).toBe(401);
	expect(
		(
			await call("/api/health", {
				headers: { authorization: `Bearer ${rotated}` },
			})
		).status,
	).toBe(200);
});

test("raw traversal paths over TCP never leave the web dist", async () => {
	const cookie = cookieHeader(await login());
	for (const path of [
		"/../../../../etc/passwd",
		"/assets/../../../package.json",
	]) {
		const body = await new Promise<string>((resolve, reject) => {
			const { hostname, port } = new URL(url);
			request({ hostname, port, path, headers: { cookie } }, (res) => {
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
