import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SECURITY_HEADERS } from "./auth.js";
import { loadConfig, type ServerConfig } from "./config.js";
import { type RunningServer, startServer } from "./start.js";

let home: string;
let config: ServerConfig;
let server: RunningServer;
let url: string;
let token: string;

beforeEach(async () => {
	home = join(mkdtempSync(join(tmpdir(), "uruk-http-")), "home");
	const dist = join(home, "..", "dist");
	mkdirSync(join(dist, "assets"), { recursive: true });
	writeFileSync(join(dist, "index.html"), "<!doctype html><p>spa</p>");
	writeFileSync(join(dist, "assets", "index-abc.js"), "app()");
	config = { ...loadConfig({ URUK_HOME: home }), httpPort: 0 };
	server = await startServer(config, { handleSignals: false, webDist: dist });
	url = server.httpUrl ?? "";
	token = readFileSync(config.tokenPath, "utf8").trim();
});

afterEach(async () => {
	await server.close();
	rmSync(join(home, ".."), { recursive: true, force: true });
});

function overSocket(
	path: string,
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
	return new Promise((resolve, reject) => {
		request({ socketPath: server.socketPath, path }, (res) => {
			let body = "";
			res.on("data", (chunk) => {
				body += chunk;
			});
			res.on("end", () =>
				resolve({ status: res.statusCode ?? 0, body, headers: res.headers }),
			);
		})
			.on("error", reject)
			.end();
	});
}

function call(path: string, init: RequestInit = {}): Promise<Response> {
	return fetch(url + path, { redirect: "manual", ...init });
}

const createProject = (headers: Record<string, string>) =>
	call("/api/projects", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ key: `p${Math.random().toString(36).slice(2, 8)}` }),
	});

const bearer = () => ({ authorization: `Bearer ${token}` });

test("the token file is 32 random bytes base64url, mode 0600", () => {
	expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(statSync(config.tokenPath).mode & 0o777).toBe(0o600);
	expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
});

test("both listeners serve the same app; only the socket skips auth", async () => {
	expect(await overSocket("/api/health")).toMatchObject({
		status: 200,
		body: JSON.stringify({ data: { status: "ok" } }),
	});
	const res = await call("/api/health", { headers: bearer() });
	expect(await res.json()).toEqual({ data: { status: "ok" } });
});

test("TCP /api without a bearer token is a 401 envelope, unknown /api too", async () => {
	for (const path of ["/api/health", "/api/nope", "/api"]) {
		const res = await call(path);
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({
			error: { code: "unauthenticated" },
		});
	}
	const unknown = await call("/api/nope", { headers: bearer() });
	expect(unknown.status).toBe(404);
	expect(await unknown.json()).toMatchObject({ error: { code: "not_found" } });
});

test.each(["Bearer wrong", "Bearer ", "Basic abc", "Token x", "Bearer a b"])(
	"authorization %j is a 401",
	async (authorization) => {
		const res = await call("/api/health", { headers: { authorization } });
		expect(res.status).toBe(401);
	},
);

test.each(["bearer", "BEARER", "Bearer"])(
	"the %s scheme is case-insensitive",
	async (scheme) => {
		const res = await call("/api/health", {
			headers: { authorization: `${scheme} ${token}` },
		});
		expect(res.status).toBe(200);
	},
);

test.each(["/", "/login", "/t/uruk-1", "/assets/index-abc.js"])(
	"the SPA shell %s is served over TCP without a token",
	async (path) => {
		const res = await call(path);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain(
			path.startsWith("/assets/") ? "app()" : "spa",
		);
	},
);

test("no response ever sets a cookie", async () => {
	for (const [path, init] of [
		["/login", {}],
		[`/login?token=${token}`, {}],
		["/", {}],
		["/api/health", { headers: bearer() }],
		["/api/health", {}],
	] as const) {
		const res = await call(path, init);
		expect(res.headers.get("set-cookie")).toBeNull();
	}
});

test.each([
	["shell", "/", {}],
	["asset", "/assets/index-abc.js", {}],
	["api", "/api/health", "bearer"],
	["401", "/api/health", {}],
	["404", "/api/nope", "bearer"],
] as const)(
	"TCP %s responses carry the hardening headers",
	async (_, path, auth) => {
		const res = await call(
			path,
			auth === "bearer" ? { headers: bearer() } : {},
		);
		expect(
			Object.fromEntries(
				Object.keys(SECURITY_HEADERS).map((h) => [h, res.headers.get(h)]),
			),
		).toEqual(SECURITY_HEADERS);
		expect(res.headers.get("content-security-policy")).toContain(
			"script-src 'self';",
		);
	},
);

test("socket responses are unchanged: no hardening headers", async () => {
	const res = await overSocket("/api/health");
	expect(res.headers["content-security-policy"]).toBeUndefined();
});

test("bearer mutations need no Origin; a foreign Origin is irrelevant", async () => {
	expect((await createProject(bearer())).status).toBe(200);
	const foreign = await createProject({
		...bearer(),
		origin: "http://evil.example",
	});
	expect(foreign.status).toBe(200);
	expect((await createProject({ origin: url })).status).toBe(401);
});

test("rewriting the token file rejects the old token at once", async () => {
	const rotated = "r".repeat(43);
	writeFileSync(config.tokenPath, `${rotated}\n`);
	expect((await call("/api/health", { headers: bearer() })).status).toBe(401);
	const ok = await call("/api/health", {
		headers: { authorization: `Bearer ${rotated}` },
	});
	expect(ok.status).toBe(200);
});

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

test("a broken token file is a clear 500 on every TCP /api request, logged once", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		writeFileSync(config.tokenPath, "short-secret\n");
		for (const headers of [
			bearer(),
			{},
			{ authorization: "Bearer short-secret" },
		]) {
			const res = await call("/api/health", { headers });
			expect(res.status).toBe(500);
			const { error } = (await res.json()) as { error: { message: string } };
			expect(error.message).toContain(config.tokenPath);
			expect(error.message).toContain("run `uruk token rotate`");
			expect(error.message).not.toContain("short-secret");
		}
		expect(log).toHaveBeenCalledOnce();
		expect(String(log.mock.calls[0]?.[0])).toContain("uruk token rotate");

		// Fixed, then unreadable: reported again, naming the cause.
		writeFileSync(config.tokenPath, `${token}\n`);
		expect((await call("/api/health", { headers: bearer() })).status).toBe(200);
		chmodSync(config.tokenPath, 0o000);
		const res = await call("/api/health", { headers: bearer() });
		expect(res.status).toBe(500);
		expect(await res.text()).toContain("EACCES");
		expect(log).toHaveBeenCalledTimes(2);
		// The shell needs no token and still loads.
		expect((await call("/")).status).toBe(200);
	} finally {
		chmodSync(config.tokenPath, 0o600);
		log.mockRestore();
	}
});
