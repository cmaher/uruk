import { spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type RunningServer, startServer } from "@uruk/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Run, spawnBin } from "./harness.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

let root: string;
let home: string;
let bin: string;
let server: RunningServer;
let httpUrl: string;
let port: number;

/** A `tailscale` stub printing $STUB_STATUS and an opener recording its args. */
function writeStubs(): void {
	bin = join(root, "bin");
	mkdirSync(bin);
	const tailscale = join(bin, "tailscale");
	writeFileSync(
		tailscale,
		`#!/bin/sh\necho "$*" >> "${join(root, "tailscale.log")}"\ncat "${join(root, "status.json")}"\n`,
	);
	writeFileSync(join(root, "status.json"), "null\n");
	const opener = `#!/bin/sh\necho "$*" >> "${join(root, "open.log")}"\n`;
	for (const name of ["open", "xdg-open"]) {
		writeFileSync(join(bin, name), opener);
		chmodSync(join(bin, name), 0o755);
	}
	chmodSync(tailscale, 0o755);
}

beforeEach(async () => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "uruk-web-")));
	home = join(root, "home");
	server = await startServer(
		{ ...loadConfig({ URUK_HOME: home }), httpPort: 0 },
		{ handleSignals: false },
	);
	httpUrl = server.httpUrl as string;
	port = Number(new URL(httpUrl).port);
	writeFileSync(join(home, "config.toml"), `http_port = ${port}\n`);
	writeStubs();
});

afterEach(async () => {
	await server.close();
	rmSync(root, { recursive: true, force: true });
});

function run(args: string[], env: NodeJS.ProcessEnv = {}): Promise<Run> {
	return spawnBin(args, {
		cwd: root,
		env: {
			URUK_HOME: home,
			TAILSCALE: join(bin, "tailscale"),
			PATH: `${bin}:${process.env.PATH}`,
			...env,
		},
	});
}

const token = () => readFileSync(join(home, "token"), "utf8").trim();

function listProjects(bearer: string): Promise<Response> {
	return fetch(`${httpUrl}/api/projects`, {
		headers: { authorization: `Bearer ${bearer}` },
	});
}

describe("uruk web", () => {
	test("prints the local login link with the token in the fragment", async () => {
		const res = await run(["web"]);
		expect(res).toMatchObject({ code: 0, stderr: "" });
		const link = `http://127.0.0.1:${port}/login#token=${token()}`;
		expect(res.stdout).toBe(`local:   ${link}\n`);
		// The token printed is one the server accepts as a bearer.
		expect((await listProjects(token())).status).toBe(200);
	});

	test("adds the tailnet link when uruk's serve handler is installed", async () => {
		writeFileSync(
			join(root, "status.json"),
			JSON.stringify({
				TCP: { [port]: { HTTPS: true } },
				Web: {
					[`box.tail.ts.net:${port}`]: {
						Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } },
					},
				},
			}),
		);
		const res = await run(["--output", "json", "web"]);
		expect(res.code).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual({
			data: {
				local: `http://127.0.0.1:${port}/login#token=${token()}`,
				tailnet: `https://box.tail.ts.net:${port}/login#token=${token()}`,
			},
		});
		expect(readFileSync(join(root, "tailscale.log"), "utf8")).toBe(
			"serve status --json\n",
		);
	});

	test("--open hands the opener a private redirect file, never the token", async () => {
		const res = await run(["web", "--open"]);
		expect(res.code).toBe(0);
		const argv = readFileSync(join(root, "open.log"), "utf8").trim();
		expect(argv).not.toContain(token());
		expect(argv).toMatch(/^\S+\/tmp\/login-[\w-]+\.html$/);
		expect(argv.startsWith(join(home, "tmp"))).toBe(true);
		expect(statSync(argv).mode & 0o777).toBe(0o600);
		expect(statSync(join(home, "tmp")).mode & 0o777).toBe(0o700);
		expect(readFileSync(argv, "utf8")).toContain(
			`location.replace(${JSON.stringify(`http://127.0.0.1:${port}/login#token=${token()}`)})`,
		);
	});

	test("--open removes stale redirect files", async () => {
		const dir = join(home, "tmp");
		mkdirSync(dir, { mode: 0o700 });
		const stale = join(dir, "login-old.html");
		const fresh = join(dir, "login-new.html");
		writeFileSync(stale, "x", { mode: 0o600 });
		writeFileSync(fresh, "x", { mode: 0o600 });
		const old = new Date(Date.now() - 5 * 60_000);
		utimesSync(stale, old, old);
		expect((await run(["web", "--open"])).code).toBe(0);
		expect(existsSync(stale)).toBe(false);
		expect(existsSync(fresh)).toBe(true);
	});

	test("a missing token file says to restart the server", async () => {
		rmSync(join(home, "token"));
		for (const args of [["web"], ["token", "show"]]) {
			const res = await run(args);
			expect(res.code).toBe(2);
			expect(res.stderr).toContain("restart uruk-server to create it");
		}
	});

	test("exit 2 without http_port", async () => {
		writeFileSync(join(home, "config.toml"), "");
		const res = await run(["web"]);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("http_port is not set");
	});
});

describe("uruk token", () => {
	test("show prints the token file's token", async () => {
		const res = await run(["token", "show"]);
		expect(res).toMatchObject({ code: 0, stdout: `${token()}\n` });
	});

	test("rotate replaces the token at once: old rejected, new accepted", async () => {
		const old = token();
		expect((await listProjects(old)).status).toBe(200);
		const res = await run(["token", "rotate"]);
		expect(res.code).toBe(0);
		expect(res.stdout).not.toContain(old);
		const fresh = token();
		expect(fresh).not.toBe(old);
		expect(fresh).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(res.stdout).not.toContain(fresh);
		expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
		expect((await listProjects(old)).status).toBe(401);
		expect((await listProjects(fresh)).status).toBe(200);
	});
});

describe("remote mode", () => {
	/** A home with no server: everything must go over TCP. */
	const remoteHome = () => {
		const dir = join(root, "remote-home");
		mkdirSync(dir, { recursive: true });
		return dir;
	};
	const remote = (args: string[], env: NodeJS.ProcessEnv = {}) =>
		run(args, {
			URUK_HOME: remoteHome(),
			URUK_URL: httpUrl,
			URUK_TOKEN: token(),
			...env,
		});

	test("talks to the server over TCP with the bearer token", async () => {
		const added = await remote(["--output", "json", "project", "list"]);
		expect(added).toMatchObject({ code: 0, stderr: "" });
		expect(JSON.parse(added.stdout)).toEqual({ data: [] });
	});

	test("a wrong token is exit 1 unauthenticated", async () => {
		const res = await remote(["project", "list"], {
			URUK_TOKEN: "x".repeat(43),
		});
		expect(res.code).toBe(1);
		expect(res.stderr).toContain("error[unauthenticated]");
	});

	test("an unreachable server is exit 3", async () => {
		const closed = await listening(createServer());
		const url = `http://127.0.0.1:${portOf(closed)}`;
		await new Promise((resolve) => closed.close(resolve));
		const res = await remote(["project", "list"], { URUK_URL: url });
		expect(res.code).toBe(3);
		expect(res.stderr).toContain(`not reachable at ${url}`);
	});

	test("a server that never answers times out with exit 3", async () => {
		const silent = await listening(createServer(() => {}));
		try {
			const res = await remote(["project", "list"], {
				URUK_URL: `http://127.0.0.1:${portOf(silent)}`,
				URUK_TIMEOUT_MS: "300",
			});
			expect(res.code).toBe(3);
			expect(res.stderr).toContain("did not respond within 0.3s");
		} finally {
			silent.close();
		}
	});

	test("[remote] in config.toml works only when the file is 0600", async () => {
		const dir = remoteHome();
		const config = join(dir, "config.toml");
		writeFileSync(
			config,
			`[remote]\nurl = "${httpUrl}"\ntoken = "${token()}"\n`,
			{ mode: 0o644 },
		);
		chmodSync(config, 0o644);
		const env = { URUK_HOME: dir };
		const open = await run(["project", "list"], env);
		expect(open.code).toBe(2);
		expect(open.stderr).toContain("readable by others");
		expect(open.stderr).not.toContain(token());
		chmodSync(config, 0o600);
		const res = await run(["--output", "json", "project", "list"], env);
		expect(res).toMatchObject({ code: 0, stdout: '{"data":[]}\n' });
	});

	test("half the env settings is a usage error", async () => {
		const res = await run(["project", "list"], { URUK_URL: httpUrl });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("both URUK_URL and URUK_TOKEN");
	});

	test.each([
		["web"],
		["token", "show"],
		["token", "rotate"],
		["dream", "path"],
		["brain", "sync"],
		["project", "init", "k"],
	])("refuses local-only `uruk %s`", async (...args) => {
		const res = await remote(args);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("not available in remote mode");
		expect(res.stderr).not.toContain(token());
	});

	test("`uruk server` refuses without --local", async () => {
		const res = await remote(["server"]);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("pass --local");
	});
});

function listening(srv: Server): Promise<Server> {
	return new Promise((resolve) =>
		srv.listen(0, "127.0.0.1", () => resolve(srv)),
	);
}

function portOf(srv: { address(): unknown }): number {
	return (srv.address() as { port: number }).port;
}

const OURS_STATUS = () =>
	JSON.stringify({
		TCP: { [port]: { HTTPS: true } },
		Web: {
			[`box.tail.ts.net:${port}`]: {
				Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } },
			},
		},
	});

function stub(name: string, body: string): string {
	const path = join(bin, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

describe("uruk web hardening", () => {
	test("no tailnet link unless http_host is 127.0.0.1", async () => {
		writeFileSync(join(root, "status.json"), OURS_STATUS());
		writeFileSync(
			join(home, "config.toml"),
			`http_port = ${port}\nhttp_host = "::1"\n`,
		);
		const res = await run(["web"]);
		expect(res.code).toBe(0);
		expect(res.stdout).toBe(
			`local:   http://[::1]:${port}/login#token=${token()}\n`,
		);
		expect(res.stderr).toContain("no tailnet link: http_host is ::1");
	});

	test("a hung tailscale costs only the tailnet link, after the local one prints", async () => {
		const hang = stub("tailscale-hang", "exec sleep 30");
		const started = Date.now();
		let firstOutput = 0;
		const res = await new Promise<Run>((resolve, reject) => {
			const child = spawn(process.execPath, [BIN, "web"], {
				cwd: root,
				env: { ...process.env, URUK_HOME: home, TAILSCALE: hang },
			});
			let stdout = "";
			let stderr = "";
			child.stdout.on("data", (c: Buffer) => {
				firstOutput ||= Date.now();
				stdout += c;
			});
			child.stderr.on("data", (c: Buffer) => (stderr += c));
			child.on("error", reject);
			child.on("close", (code) =>
				resolve({ code: code ?? -1, stdout, stderr }),
			);
		});
		const finished = Date.now();
		expect(res.code).toBe(0);
		expect(res.stdout).toBe(
			`local:   http://127.0.0.1:${port}/login#token=${token()}\n`,
		);
		expect(res.stderr).toContain("no answer within 5s");
		expect(finished - started).toBeLessThan(15_000);
		expect(finished - firstOutput).toBeGreaterThan(3_000);
	});

	test("a failing opener's error never shows the token", async () => {
		stub("open", 'echo "cannot open $1 ($1)" >&2; exit 1');
		stub("xdg-open", 'echo "cannot open $1 ($1)" >&2; exit 1');
		const res = await run(["--output", "json", "web", "--open"]);
		expect(res.code).toBe(1);
		expect(res.stderr).toContain("cannot open");
		expect(res.stderr).not.toContain(token());
		// The redirect file holding the token is removed when the opener fails.
		expect(readdirSync(join(home, "tmp"))).toEqual([]);
	});
});

describe("remote mode hardening", () => {
	const remoteHome = () => {
		const dir = join(root, "remote-home");
		mkdirSync(dir, { recursive: true });
		return dir;
	};
	const remote = (env: NodeJS.ProcessEnv) =>
		run(["--output", "json", "project", "list"], {
			URUK_HOME: remoteHome(),
			URUK_URL: httpUrl,
			URUK_TOKEN: token(),
			...env,
		});

	test("a config.toml syntax error never echoes a [remote] token", async () => {
		writeFileSync(
			join(remoteHome(), "config.toml"),
			'[remote]\nurl = "https://h.ts.net:7477"\ntoken = SECRET-abc123\n',
			{ mode: 0o600 },
		);
		const res = await run(["project", "list"], { URUK_HOME: remoteHome() });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("at line 3, column");
		expect(res.stderr).not.toContain("SECRET");
	});

	test("a world-readable [remote] config is refused even when the env overrides it", async () => {
		const config = join(remoteHome(), "config.toml");
		writeFileSync(
			config,
			'[remote]\nurl = "https://h.ts.net:7477"\ntoken = "t"\n',
		);
		chmodSync(config, 0o644);
		const res = await remote({});
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("readable by others");
	});

	test("http:// to a loopback host is allowed", async () => {
		const res = await remote({ URUK_URL: `http://localhost:${port}` });
		expect(res).toMatchObject({ code: 0, stdout: '{"data":[]}\n' });
	});

	test("http:// to a non-loopback host is refused", async () => {
		const res = await remote({ URUK_URL: "http://box.tail.ts.net:7477" });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("in the clear");
	});

	test.each([
		["user name", "http://u@127.0.0.1:1"],
		["password", "http://:p@127.0.0.1:1"],
		["path", "http://127.0.0.1:1/base"],
		["query", "http://127.0.0.1:1/?q=1"],
		["fragment", "http://127.0.0.1:1/#h"],
		["scheme", "ftp://127.0.0.1:1"],
	])("a URL with a %s is refused", async (_name, url) => {
		const res = await remote({ URUK_URL: url });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("must be an http(s) origin");
	});

	test.each([
		["LF", "abc\nX-Injected: 1"],
		["CR", "abc\rX-Injected: 1"],
		["space", "abc def"],
	])("a token with %s is refused without echoing it", async (_name, bad) => {
		const res = await remote({ URUK_TOKEN: bad });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("printable ASCII");
		expect(res.stderr).not.toContain("Injected");
	});

	test("a redirect is refused and never followed", async () => {
		let followed = 0;
		const target = createHttpServer((_req, res) => {
			followed++;
			res.setHeader("content-type", "application/json");
			res.end('{"data":[]}');
		});
		await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
		const redirector = createHttpServer((req, res) => {
			res.statusCode = 302;
			res.setHeader("location", `http://127.0.0.1:${portOf(target)}${req.url}`);
			res.end();
		});
		await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
		try {
			const res = await remote({
				URUK_URL: `http://127.0.0.1:${portOf(redirector)}`,
			});
			expect(res.code).toBe(3);
			expect(followed).toBe(0);
		} finally {
			target.close();
			redirector.close();
		}
	});
});
