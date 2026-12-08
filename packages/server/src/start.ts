import { chmodSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { connect } from "node:net";
import { dirname } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { type Db, migrate, openDatabase } from "@uruk/core";
import { createApp, createManagers } from "./app.js";
import { loadConfig, type ServerConfig } from "./config.js";

export interface RunningServer {
	socketPath: string;
	/** Stops accepting connections, closes the DB and removes the socket. */
	close(): Promise<void>;
}

export interface StartOptions {
	/** Close on SIGINT/SIGTERM (default true). */
	handleSignals?: boolean;
}

/**
 * Opens and migrates the DB and serves the app on the Unix socket (mode 0600).
 * Refuses to start when a live server answers on the socket; a stale socket
 * left by a crash is replaced.
 */
export async function startServer(
	config: ServerConfig = loadConfig(),
	options: StartOptions = {},
): Promise<RunningServer> {
	mkdirSync(config.home, { recursive: true, mode: 0o700 });
	mkdirSync(dirname(config.socketPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(config.dbPath), { recursive: true, mode: 0o700 });
	await clearStaleSocket(config.socketPath);

	const db = openDatabase(config.dbPath);
	let server: Server;
	try {
		migrate(db);
		const app = createApp(createManagers(db));
		server = createAdaptorServer({ fetch: app.fetch }) as Server;
		await listen(server, config.socketPath);
	} catch (err) {
		db.close();
		throw err;
	}
	return running(server, db, config.socketPath, options.handleSignals ?? true);
}

function running(
	server: Server,
	db: Db,
	socketPath: string,
	handleSignals: boolean,
): RunningServer {
	let closing: Promise<void> | undefined;
	const onSignal = () => {
		close().catch((err: unknown) => {
			console.error("uruk-server: shutdown failed:", err);
			process.exitCode = 1;
		});
	};
	const close = () => {
		closing ??= new Promise<void>((resolve, reject) => {
			process.off("SIGINT", onSignal);
			process.off("SIGTERM", onSignal);
			server.close((err) => {
				db.close();
				rmSync(socketPath, { force: true });
				if (err) reject(err);
				else resolve();
			});
			server.closeAllConnections();
		});
		return closing;
	};
	if (handleSignals) {
		process.on("SIGINT", onSignal);
		process.on("SIGTERM", onSignal);
	}
	return { socketPath, close };
}

/** Listens with umask 0177 so the socket is never briefly open to others, then chmods 0600. */
function listen(server: Server, socketPath: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const onError = (err: Error) => reject(err);
		server.once("error", onError);
		const previous = process.umask(0o177);
		try {
			server.listen(socketPath, () => {
				server.off("error", onError);
				chmodSync(socketPath, 0o600);
				resolve();
			});
		} finally {
			process.umask(previous);
		}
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
