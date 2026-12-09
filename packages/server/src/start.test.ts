import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadConfig, type ServerConfig } from "./config.js";
import { listen, type RunningServer, startServer } from "./start.js";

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
		request({ socketPath, path, agent: false }, (res) => {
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
	expect(await get(server.socketPath, "/api/health")).toEqual({
		data: { status: "ok" },
	});
	expect(statSync(server.socketPath).mode & 0o777).toBe(0o600);
	expect(statSync(home).mode & 0o777).toBe(0o700);
	expect(await get(server.socketPath, "/api/projects")).toEqual({ data: [] });
});

test("refuses to start while a live server answers on the socket", async () => {
	await start();
	const otherDb = { ...config, dbPath: join(home, "other.db") };
	await expect(startServer(otherDb, { handleSignals: false })).rejects.toThrow(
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
	expect(await get(server.socketPath, "/api/health")).toEqual({
		data: { status: "ok" },
	});
});

test("tightens a pre-existing 0755 home and creates the DB files 0600", async () => {
	mkdirSync(home, { mode: 0o755 });
	chmodSync(home, 0o755);
	await start();
	expect(statSync(home).mode & 0o777).toBe(0o700);
	for (const suffix of ["", "-wal", "-shm"]) {
		expect(statSync(config.dbPath + suffix).mode & 0o777).toBe(0o600);
	}
});

test("a second server for the same DB is refused even without the socket", async () => {
	await start();
	rmSync(config.socketPath);
	await expect(startServer(config, { handleSignals: false })).rejects.toThrow(
		`uruk-server already running (pid ${process.pid}) for ${config.dbPath}`,
	);
});

test("a second home pointing at the same db_path is refused", async () => {
	await start();
	const other = join(home, "..", "other");
	await expect(
		startServer(
			{
				...loadConfig({ URUK_HOME: other }),
				socketPath: join(other, "s.sock"),
				dbPath: config.dbPath,
			},
			{ handleSignals: false },
		),
	).rejects.toThrow(`already running (pid ${process.pid})`);
});

test("a stale lock left by a dead pid is taken over and released on close", async () => {
	const dead = spawnSync(process.execPath, ["-e", ""]).pid;
	mkdirSync(home);
	writeFileSync(`${config.dbPath}.lock`, `${dead}\n`);
	const server = await start();
	expect(readFileSync(`${config.dbPath}.lock`, "utf8")).toBe(
		`${process.pid}\n`,
	);
	expect(await get(server.socketPath, "/api/health")).toEqual({
		data: { status: "ok" },
	});
	await started.pop()?.close();
	expect(existsSync(`${config.dbPath}.lock`)).toBe(false);
});

test("a socket path over 103 bytes is rejected before listening", async () => {
	const socketPath = join(home, "x".repeat(110));
	await expect(
		startServer({ ...config, socketPath }, { handleSignals: false }),
	).rejects.toThrow(/socket path is \d+ bytes; Unix sockets allow at most 103/);
});

test("EADDRINUSE while listening reads as already running", async () => {
	mkdirSync(home);
	const path = join(home, "busy.sock");
	writeFileSync(path, "");
	await expect(listen(createHttpServer(), path)).rejects.toThrow(
		`uruk-server is already running at ${path}`,
	);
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

test("first start seeds the default views, a restart keeps edits", async () => {
	const first = await start();
	const names = async (s: RunningServer) =>
		(
			(await get(s.socketPath, "/api/views")) as { data: { name: string }[] }
		).data.map((v) => v.name);
	expect(await names(first)).toEqual(["Open", "Ready", "Recently closed"]);
	await first.close();
	started.splice(started.indexOf(first), 1);
	const db = (await import("@uruk/core")).openDatabase(config.dbPath);
	db.prepare("DELETE FROM view WHERE name = 'Ready'").run();
	db.close();
	const second = await start();
	expect(await names(second)).toEqual(["Open", "Recently closed"]);
	// Deleting every view sticks across restarts, and the internal seed flag
	// never shows up in the settings API.
	await second.close();
	started.splice(started.indexOf(second), 1);
	const db2 = (await import("@uruk/core")).openDatabase(config.dbPath);
	db2.prepare("DELETE FROM view").run();
	db2.close();
	const third = await start();
	expect(await names(third)).toEqual([]);
	expect(await get(third.socketPath, "/api/settings")).toEqual({
		data: { theme: null },
	});
});
