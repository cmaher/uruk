import { spawn } from "node:child_process";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Run } from "./harness.js";

const SCRIPT = fileURLToPath(
	new URL("../../../../scripts/tailnet.sh", import.meta.url),
);
const PORT = 7477;
const OURS_WEB = { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORT}` } } };
const OURS = {
	TCP: { "443": { HTTPS: true }, [PORT]: { HTTPS: true } },
	Web: {
		"box.tail.ts.net:443": {
			Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } },
		},
		[`box.tail.ts.net:${PORT}`]: OURS_WEB,
	},
};
const OTHER_PORTS = {
	TCP: { "4444": { HTTPS: true }, "6969": { TCPForward: "127.0.0.1:22" } },
	Web: {
		"box.tail.ts.net:4444": {
			Handlers: { "/": { Proxy: "http://127.0.0.1:4444" } },
		},
	},
};
const FOREIGN: Record<string, unknown> = {
	"another proxy on our port": {
		TCP: { [PORT]: { HTTPS: true } },
		Web: {
			[`box.tail.ts.net:${PORT}`]: {
				Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } },
			},
		},
	},
	"an extra path on our port": {
		TCP: { [PORT]: { HTTPS: true } },
		Web: {
			[`box.tail.ts.net:${PORT}`]: {
				Handlers: { ...OURS_WEB.Handlers, "/x": { Path: "/tmp" } },
			},
		},
	},
	"a raw TCP forward on our port": {
		TCP: { [PORT]: { TCPForward: "127.0.0.1:22" } },
	},
	"funnel on our handler": {
		...OURS,
		AllowFunnel: { [`box.tail.ts.net:${PORT}`]: true },
	},
	"a foreground session on our port": {
		Foreground: { abc: { TCP: { [PORT]: { HTTPS: true } } } },
	},
};

let root: string;
let home: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "uruk-tailnet-")));
	home = join(root, "home");
	mkdirSync(home);
	writeFileSync(join(home, "config.toml"), `http_port = ${PORT}\n`);
	// The stub prints status.json; `serve --bg …` swaps in after.json if present.
	writeFileSync(
		join(root, "tailscale"),
		[
			"#!/bin/sh",
			`echo "$*" >> "${join(root, "calls.log")}"`,
			'if [ "$1 $2" = "serve status" ]; then',
			`  cat "${join(root, "status.json")}"; exit 0`,
			"fi",
			`if [ -f "${join(root, "after.json")}" ]; then mv "${join(root, "after.json")}" "${join(root, "status.json")}"; fi`,
		].join("\n"),
	);
	chmodSync(join(root, "tailscale"), 0o755);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function status(value: unknown, file = "status.json"): void {
	writeFileSync(
		join(root, file),
		typeof value === "string" ? value : JSON.stringify(value),
	);
}

function calls(): string[] {
	const log = join(root, "calls.log");
	return existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
}

const READ = "serve status --json";
const ON = `serve --bg --https=${PORT} http://127.0.0.1:${PORT}`;
const OFF = `serve --https=${PORT} off`;

function tailnet(...args: string[]): Promise<Run> {
	return new Promise((resolve, reject) => {
		const child = spawn("sh", [SCRIPT, ...args], {
			env: {
				PATH: process.env.PATH,
				URUK_HOME: home,
				TAILSCALE: join(root, "tailscale"),
			},
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (c: Buffer) => (stdout += c));
		child.stderr.on("data", (c: Buffer) => (stderr += c));
		child.on("error", reject);
		child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
	});
}

describe("on", () => {
	test.each([
		["empty (null)", "null"],
		["empty ({})", {}],
		["other ports only", OTHER_PORTS],
	])("%s: serves exactly our port", async (_name, before) => {
		status(before);
		status(OURS, "after.json");
		const res = await tailnet("on");
		expect(res).toMatchObject({
			code: 0,
			stdout: `serving https://box.tail.ts.net:${PORT}\n`,
		});
		expect(calls()).toEqual([READ, ON, READ]);
	});

	test("ours already: no-op", async () => {
		status(OURS);
		const res = await tailnet("on");
		expect(res.code).toBe(0);
		expect(res.stdout).toContain(
			`already served: https://box.tail.ts.net:${PORT}`,
		);
		expect(calls()).toEqual([READ]);
	});

	test.each(Object.entries(FOREIGN))(
		"%s: refuses, exit 1",
		async (_name, value) => {
			status(value);
			const res = await tailnet("on");
			expect(res.code).toBe(1);
			expect(res.stderr).toContain(`HTTPS port ${PORT} is already served`);
			expect(calls()).toEqual([READ]);
		},
	);

	test.each([
		["not json", "{nope"],
		["wrong shape", { TCP: [] }],
		["array", "[]"],
	])("malformed status (%s): refuses, exit 1", async (_name, value) => {
		status(value);
		const res = await tailnet("on");
		expect(res.code).toBe(1);
		expect(res.stderr).toContain("refusing to touch serve config");
		expect(calls()).toEqual([READ]);
	});
});

describe("off", () => {
	test("removes only our handler", async () => {
		status(OURS);
		const res = await tailnet("off");
		expect(res.code).toBe(0);
		expect(calls()).toEqual([READ, OFF]);
	});

	test.each([["free", OTHER_PORTS], ...Object.entries(FOREIGN)])(
		"%s: refuses, exit 1",
		async (_name, value) => {
			status(value);
			const res = await tailnet("off");
			expect(res.code).toBe(1);
			expect(res.stderr).toContain("refusing");
			expect(calls()).toEqual([READ]);
		},
	);
});

describe("status", () => {
	test("prints the URL when ours", async () => {
		status(OURS);
		const res = await tailnet("status");
		expect(res).toMatchObject({
			code: 0,
			stdout: `https://box.tail.ts.net:${PORT}\n`,
		});
	});

	test.each([["free", OTHER_PORTS], ...Object.entries(FOREIGN)])(
		"%s: prints nothing",
		async (_name, value) => {
			status(value);
			expect(await tailnet("status")).toMatchObject({ code: 0, stdout: "" });
			expect(calls()).toEqual([READ]);
		},
	);
});

test("missing http_port: exit 2 without calling tailscale", async () => {
	writeFileSync(join(home, "config.toml"), "");
	const res = await tailnet("on");
	expect(res.code).toBe(2);
	expect(res.stderr).toContain("http_port is not set");
	expect(calls()).toEqual([]);
});

test("bad action: exit 2", async () => {
	const res = await tailnet("reset");
	expect(res.code).toBe(2);
	expect(calls()).toEqual([]);
});

test.each([
	[
		"http_host ::1",
		`http_port = ${PORT}\nhttp_host = "::1"\n`,
		"http_host is ::1",
	],
	["http_port 443", "http_port = 443\n", "http_port 443"],
])("%s: exit 2 without calling tailscale", async (_name, config, message) => {
	writeFileSync(join(home, "config.toml"), config);
	status(OURS);
	for (const action of ["on", "off", "status"]) {
		const res = await tailnet(action);
		expect(res.code).toBe(2);
		expect(res.stderr).toContain(message);
	}
	expect(calls()).toEqual([]);
});

test("a hung tailscale fails after 5s with exit 1", async () => {
	writeFileSync(join(root, "tailscale"), "#!/bin/sh\nexec sleep 30\n");
	const started = Date.now();
	const res = await tailnet("on");
	expect(res.code).toBe(1);
	expect(res.stderr).toContain("no answer within 5s");
	expect(Date.now() - started).toBeLessThan(15_000);
}, 60_000);
