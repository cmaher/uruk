import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type RunningServer, startServer } from "@uruk/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Run, spawnBin, spawnProgram } from "./harness.js";

vi.setConfig({ testTimeout: 60_000 });

const UR_EXPORT = fileURLToPath(
	new URL("../../../core/test/fixtures/ur-export.jsonl", import.meta.url),
);
const BIN = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

let root: string;
let home: string;
let bin: string;
let server: RunningServer;
let httpUrl: string;
let port: number;

/** A `tailscale` stub printing status.json and an opener recording its args. */
function writeStubs(): void {
	bin = join(root, "bin");
	mkdirSync(bin);
	writeFileSync(join(root, "status.json"), "null\n");
	stub(
		"tailscale",
		`echo "$*" >> "${join(root, "tailscale.log")}"\ncat "${join(root, "status.json")}"`,
	);
	for (const name of ["open", "xdg-open"]) {
		stub(name, `echo "$*" >> "${join(root, "open.log")}"`);
	}
}

function stub(name: string, body: string): string {
	const path = join(bin, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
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

const local = () => `http://127.0.0.1:${port}/`;

const OURS_STATUS = () =>
	JSON.stringify({
		TCP: { [port]: { HTTPS: true } },
		Web: {
			[`box.tail.ts.net:${port}`]: {
				Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } },
			},
		},
	});

describe("uruk web", () => {
	test("prints the plain local URL, whose API needs no credentials", async () => {
		const res = await run(["web"]);
		expect(res).toMatchObject({
			code: 0,
			stderr: "",
			stdout: `local:   ${local()}\n`,
		});
		expect((await fetch(`${local()}api/projects`)).status).toBe(200);
		expect(existsSync(join(home, "token"))).toBe(false);
	});

	test("adds the tailnet URL when uruk's serve handler is installed", async () => {
		writeFileSync(join(root, "status.json"), OURS_STATUS());
		const res = await run(["--output", "json", "web"]);
		expect(res.code).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual({
			data: { local: local(), tailnet: `https://box.tail.ts.net:${port}/` },
		});
		expect(readFileSync(join(root, "tailscale.log"), "utf8")).toBe(
			"serve status --json\n",
		);
	});

	test("--open opens the plain local URL", async () => {
		const res = await run(["web", "--open"]);
		expect(res.code).toBe(0);
		expect(readFileSync(join(root, "open.log"), "utf8")).toBe(`${local()}\n`);
		expect(existsSync(join(home, "tmp"))).toBe(false);
	});

	test("a failing opener is exit 1", async () => {
		stub("open", 'echo "cannot open $1" >&2; exit 1');
		stub("xdg-open", 'echo "cannot open $1" >&2; exit 1');
		const res = await run(["web", "--open"]);
		expect(res.code).toBe(1);
		expect(res.stderr).toContain("cannot open");
	});

	test("exit 2 without http_port", async () => {
		writeFileSync(join(home, "config.toml"), "");
		const res = await run(["web"]);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("http_port is not set");
	});

	test("no tailnet URL unless http_host is 127.0.0.1", async () => {
		writeFileSync(join(root, "status.json"), OURS_STATUS());
		writeFileSync(
			join(home, "config.toml"),
			`http_port = ${port}\nhttp_host = "::1"\n`,
		);
		const res = await run(["web"]);
		expect(res.code).toBe(0);
		expect(res.stdout).toBe(`local:   http://[::1]:${port}/\n`);
		expect(res.stderr).toContain("no tailnet link: http_host is ::1");
	});

	test("a hung tailscale costs only the tailnet URL, after the local one prints", async () => {
		const hang = stub("tailscale-hang", "exec sleep 30");
		const started = Date.now();
		let firstOutput = 0;
		const res = await spawnProgram(process.execPath, [BIN, "web"], {
			cwd: root,
			env: { ...process.env, URUK_HOME: home, TAILSCALE: hang },
			onStdout: () => {
				firstOutput ||= Date.now();
			},
		});
		const finished = Date.now();
		expect(res.code).toBe(0);
		expect(res.stdout).toBe(`local:   ${local()}\n`);
		expect(res.stderr).toContain("no answer within 5s");
		expect(finished - started).toBeLessThan(15_000);
		expect(finished - firstOutput).toBeGreaterThan(3_000);
	});

	test("there is no `uruk token` command", async () => {
		const res = await run(["token", "show"]);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("unknown command 'token'");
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
		run(args, { URUK_HOME: remoteHome(), URUK_URL: httpUrl, ...env });
	const list = (env: NodeJS.ProcessEnv = {}) =>
		remote(["--output", "json", "project", "list"], env);

	test("talks to the server over TCP with URUK_URL alone", async () => {
		expect(await list()).toMatchObject({
			code: 0,
			stderr: "",
			stdout: '{"data":[]}\n',
		});
	});

	test("import ur works over TCP: its body passes the drive-by guard", async () => {
		const res = await remote(["--output", "json", "import", "ur", UR_EXPORT]);
		expect(res).toMatchObject({ code: 0, stderr: "" });
		const { data } = JSON.parse(res.stdout) as {
			data: { imported: { tickets: number } };
		};
		expect(data.imported.tickets).toBeGreaterThan(0);
	});

	test("[remote] url in config.toml works", async () => {
		writeFileSync(
			join(remoteHome(), "config.toml"),
			`[remote]\nurl = "${httpUrl}"\n`,
		);
		const res = await list({ URUK_URL: "" });
		expect(res).toMatchObject({ code: 0, stdout: '{"data":[]}\n' });
	});

	test("[remote] token is a clear error: authentication was removed", async () => {
		writeFileSync(
			join(remoteHome(), "config.toml"),
			`[remote]\nurl = "${httpUrl}"\ntoken = "old"\n`,
		);
		const res = await list({ URUK_URL: "" });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("authentication was removed");
		expect(res.stderr).toContain("token");
	});

	test("a config.toml syntax error never echoes the file's content", async () => {
		writeFileSync(
			join(remoteHome(), "config.toml"),
			"[remote]\nname = 1\nurl = SECRET-abc123\n",
		);
		const res = await list();
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("at line 3, column");
		expect(res.stderr).not.toContain("SECRET");
	});

	test("an unreachable server is exit 3", async () => {
		const closed = await listening(createServer());
		const url = `http://127.0.0.1:${portOf(closed)}`;
		await new Promise((resolve) => closed.close(resolve));
		const res = await list({ URUK_URL: url });
		expect(res.code).toBe(3);
		expect(res.stderr).toContain(`not reachable at ${url}`);
	});

	test("a server that never answers times out with exit 3", async () => {
		const silent = await listening(createServer(() => {}));
		try {
			const res = await list({
				URUK_URL: `http://127.0.0.1:${portOf(silent)}`,
				URUK_TIMEOUT_MS: "300",
			});
			expect(res.code).toBe(3);
			expect(res.stderr).toContain("did not respond within 0.3s");
		} finally {
			silent.close();
		}
	});

	test.each([
		["user name", "http://u@127.0.0.1:1"],
		["password", "http://:p@127.0.0.1:1"],
		["path", "http://127.0.0.1:1/base"],
		["query", "http://127.0.0.1:1/?q=1"],
		["fragment", "http://127.0.0.1:1/#h"],
		["scheme", "ftp://127.0.0.1:1"],
	])("a URL with a %s is refused", async (_name, url) => {
		const res = await list({ URUK_URL: url });
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("must be an http(s) origin");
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
			const res = await list({
				URUK_URL: `http://127.0.0.1:${portOf(redirector)}`,
			});
			expect(res.code).toBe(3);
			expect(followed).toBe(0);
		} finally {
			target.close();
			redirector.close();
		}
	});

	test.each([
		["web"],
		["dream", "path"],
		["brain", "sync"],
		["project", "init", "k"],
	])("refuses local-only `uruk %s`", async (...args) => {
		const res = await remote(args);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain("not available in remote mode");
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
