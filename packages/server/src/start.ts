import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { dirname, join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import {
	type Clock,
	createManagers,
	type Db,
	migrate,
	openDatabase,
} from "@uruk/core";
import { createApp } from "./app.js";
import { assertLoopback, loadConfig, type ServerConfig } from "./config.js";
import { SOCKET_ENV } from "./guard.js";
import { acquireDbLock } from "./lock.js";

/** macOS `sun_path` holds 104 bytes including the terminating NUL. */
const MAX_SOCKET_PATH_BYTES = 103;

export interface RunningServer {
	socketPath: string;
	/** `http://<host>:<port>` of the TCP listener, when `http_port` is set. */
	httpUrl?: string;
	/** Stops accepting connections, closes the DB and removes the socket. */
	close(): Promise<void>;
}

export interface StartOptions {
	/** Close on SIGINT/SIGTERM (default true). */
	handleSignals?: boolean;
	/** Built SPA directory (default `packages/web/dist`). */
	webDist?: string;
	/** The server's clock (default: the system's); tests move it to age sessions. */
	clock?: Clock;
}

/**
 * Takes the DB's single-writer lock, opens and migrates the DB (files 0600)
 * and serves the app on the Unix socket (mode 0600) and, when `http_port` is
 * set, on loopback TCP. There is no authentication: TCP requests only pass
 * the app's request guard (Host, JSON and Origin checks). Refuses to start when
 * another live server holds the DB lock or answers on the socket, or the
 * port is taken; a stale lock or socket left by a crash is replaced.
 */
export async function startServer(
	config: ServerConfig = loadConfig(),
	options: StartOptions = {},
): Promise<RunningServer> {
	const { socketPath, dbPath } = config;
	const socketBytes = Buffer.byteLength(socketPath);
	if (socketBytes > MAX_SOCKET_PATH_BYTES) {
		throw new Error(
			`socket path is ${socketBytes} bytes; Unix sockets allow at most ${MAX_SOCKET_PATH_BYTES}: ${socketPath}`,
		);
	}
	mkdirSync(config.home, { recursive: true, mode: 0o700 });
	// uruk's own directory: tighten it even when it already existed.
	chmodSync(config.home, 0o700);
	mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
	if (config.httpPort !== undefined) assertLoopback(config.httpHost);

	const lockPath = acquireDbLock(dbPath);
	let db: Db | undefined;
	const servers: Server[] = [];
	try {
		await clearStaleSocket(socketPath);
		db = withUmask(() => openPrivateDatabase(dbPath));
		const managers = createManagers(db, options.clock);
		// The default views, once per DB (see ViewManager.seedDefaults).
		managers.views.seedDefaults();
		const app = createApp(
			managers,
			options.webDist === undefined ? {} : { webDist: options.webDist },
		);
		const socketServer = createAdaptorServer({
			fetch: (req, env) => app.fetch(req, { ...env, ...SOCKET_ENV }),
		}) as Server;
		await listen(socketServer, socketPath);
		servers.push(socketServer);
		let httpUrl: string | undefined;
		if (config.httpPort !== undefined) {
			const tcp = createAdaptorServer({ fetch: app.fetch }) as Server;
			httpUrl = await listenTcp(tcp, config);
			servers.push(tcp);
		}
		return running(servers, db, lockPath, socketPath, httpUrl, options);
	} catch (err) {
		await Promise.all(servers.map(closeServer));
		if (servers.length > 0) rmSync(socketPath, { force: true });
		db?.close();
		rmSync(lockPath, { force: true });
		throw err;
	}
}

/** Binds `http_host:http_port`; a taken port names the port and the config key. */
function listenTcp(server: Server, config: ServerConfig): Promise<string> {
	const { httpHost, httpPort } = config;
	return new Promise((resolve, reject) => {
		const onError = (err: NodeJS.ErrnoException) => {
			reject(
				err.code === "EADDRINUSE"
					? new Error(
							`port ${httpPort} on ${httpHost} is already in use; set a free http_port in ${join(config.home, "config.toml")}`,
						)
					: err,
			);
		};
		server.once("error", onError);
		server.listen(httpPort, httpHost, () => {
			server.off("error", onError);
			const { port } = server.address() as AddressInfo;
			const host = httpHost.includes(":") ? `[${httpHost}]` : httpHost;
			resolve(`http://${host}:${port}`);
		});
	});
}

function closeServer(server: Server): Promise<void> {
	return new Promise((resolve, reject) => {
		server.close((err) => (err ? reject(err) : resolve()));
		server.closeAllConnections();
	});
}

/** Runs `fn` with umask 077 so files it creates are private to this user. */
function withUmask<T>(fn: () => T, mask = 0o077): T {
	const previous = process.umask(mask);
	try {
		return fn();
	} finally {
		process.umask(previous);
	}
}

/** Opens and migrates the DB; an existing DB file is made 0600 first so its -wal/-shm inherit that. */
function openPrivateDatabase(dbPath: string): Db {
	if (existsSync(dbPath)) chmodSync(dbPath, 0o600);
	const db = openDatabase(dbPath);
	try {
		migrate(db);
	} catch (err) {
		db.close();
		throw err;
	}
	return db;
}

function running(
	servers: Server[],
	db: Db,
	lockPath: string,
	socketPath: string,
	httpUrl: string | undefined,
	options: StartOptions,
): RunningServer {
	let closing: Promise<void> | undefined;
	const onSignal = () => {
		close().catch((err: unknown) => {
			console.error("uruk-server: shutdown failed:", err);
			process.exitCode = 1;
		});
	};
	const close = () => {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		closing ??= Promise.allSettled(servers.map(closeServer)).then((results) => {
			db.close();
			rmSync(socketPath, { force: true });
			rmSync(lockPath, { force: true });
			const failed = results.find((r) => r.status === "rejected");
			if (failed) throw failed.reason;
		});
		return closing;
	};
	if (options.handleSignals ?? true) {
		process.on("SIGINT", onSignal);
		process.on("SIGTERM", onSignal);
	}
	return { socketPath, ...(httpUrl === undefined ? {} : { httpUrl }), close };
}

/**
 * Listens with umask 0177 so the socket is never briefly open to others, then
 * chmods 0600. EADDRINUSE (another server bound first) is reported as such.
 */
export function listen(server: Server, socketPath: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const onError = (err: NodeJS.ErrnoException) => {
			reject(
				err.code === "EADDRINUSE"
					? new Error(`uruk-server is already running at ${socketPath}`)
					: err,
			);
		};
		server.once("error", onError);
		withUmask(() => {
			server.listen(socketPath, () => {
				server.off("error", onError);
				chmodSync(socketPath, 0o600);
				resolve();
			});
		}, 0o177);
	});
}

/** Removes a socket no server answers on; throws when one does or the path is not a socket. */
async function clearStaleSocket(socketPath: string): Promise<void> {
	let isSocket: boolean;
	try {
		isSocket = lstatSync(socketPath).isSocket();
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		throw err;
	}
	if (!isSocket) {
		throw new Error(
			`${socketPath} exists and is not a socket; refusing to replace it`,
		);
	}
	if (await answers(socketPath)) {
		throw new Error(`uruk-server is already running at ${socketPath}`);
	}
	rmSync(socketPath);
}

function answers(socketPath: string): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", (err: NodeJS.ErrnoException) => {
			socket.destroy();
			if (err.code === "ECONNREFUSED" || err.code === "ENOENT") resolve(false);
			else reject(err);
		});
	});
}
