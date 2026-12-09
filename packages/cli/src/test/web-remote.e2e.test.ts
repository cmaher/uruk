import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type RunningServer, startServer } from "@uruk/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Run, spawnBin } from "./harness.js";

vi.setConfig({ testTimeout: 60_000 });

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
	test("prints a working local login link", async () => {
		const res = await run(["web"]);
		expect(res).toMatchObject({ code: 0, stderr: "" });
		const link = `http://127.0.0.1:${port}/login?token=${token()}`;
		expect(res.stdout).toBe(`local:   ${link}\n`);
		const login = await fetch(link, { redirect: "manual" });
		expect(login.status).toBe(302);
		expect(login.headers.get("set-cookie")).toContain("uruk_session=");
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
				local: `http://127.0.0.1:${port}/login?token=${token()}`,
				tailnet: `https://box.tail.ts.net:${port}/login?token=${token()}`,
			},
		});
		expect(readFileSync(join(root, "tailscale.log"), "utf8")).toBe(
			"serve status --json\n",
		);
	});

	test("--open opens the local link", async () => {
		const res = await run(["web", "--open"]);
		expect(res.code).toBe(0);
		expect(readFileSync(join(root, "open.log"), "utf8")).toBe(
			`http://127.0.0.1:${port}/login?token=${token()}\n`,
		);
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

function portOf(srv: Server): number {
	return (srv.address() as { port: number }).port;
}
