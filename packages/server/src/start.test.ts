import {
	mkdirSync,
	mkdtempSync,
	renameSync,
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

let home: string;
let config: ServerConfig;
const started: RunningServer[] = [];

beforeEach(() => {
	home = join(mkdtempSync(join(tmpdir(), "uruk-")), "home");
	config = loadConfig({ URUK_HOME: home });
});

afterEach(async () => {
	await Promise.all(started.splice(0).map((s) => s.close()));
	rmSync(join(home, ".."), { recursive: true, force: true });
});

async function start(): Promise<RunningServer> {
	const server = await startServer(config, { handleSignals: false });
	started.push(server);
	return server;
}

function get(socketPath: string, path: string): Promise<unknown> {
	return new Promise((resolve, reject) => {
		request({ socketPath, path }, (res) => {
			let text = "";
			res.on("data", (chunk) => {
				text += chunk;
			});
			res.on("end", () => resolve(JSON.parse(text)));
		})
			.on("error", reject)
			.end();
	});
}

test("serves /health over a 0600 socket in a 0700 home", async () => {
	const server = await start();
	expect(server.socketPath).toBe(join(home, "server.sock"));
	expect(await get(server.socketPath, "/health")).toEqual({
		data: { status: "ok" },
	});
	expect(statSync(server.socketPath).mode & 0o777).toBe(0o600);
	expect(statSync(home).mode & 0o777).toBe(0o700);
	expect(await get(server.socketPath, "/projects")).toEqual({ data: [] });
});

test("refuses to start while a live server answers", async () => {
	await start();
	await expect(startServer(config, { handleSignals: false })).rejects.toThrow(
		`uruk-server is already running at ${config.socketPath}`,
	);
});

test("replaces a stale socket", async () => {
	// Simulate a crash: bind elsewhere, move the socket file into place, then
	// stop listening; the file stays and connections to it are refused.
	mkdirSync(home);
	const tmp = join(home, "tmp.sock");
	const orphan = createServer();
	await new Promise<void>((resolve) => orphan.listen(tmp, () => resolve()));
	renameSync(tmp, config.socketPath);
	await new Promise<void>((resolve) => orphan.close(() => resolve()));
	expect(statSync(config.socketPath).isSocket()).toBe(true);

	const server = await start();
	expect(await get(server.socketPath, "/health")).toEqual({
		data: { status: "ok" },
	});
});

test("refuses to replace a non-socket file", async () => {
	await start();
	await started.pop()?.close();
	writeFileSync(config.socketPath, "");
	await expect(startServer(config, { handleSignals: false })).rejects.toThrow(
		"is not a socket",
	);
});

test("close removes the socket", async () => {
	const server = await start();
	await started.pop()?.close();
	expect(() => statSync(server.socketPath)).toThrow();
});
