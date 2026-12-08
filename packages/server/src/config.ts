import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";

export interface ServerConfig {
	/** `$URUK_HOME`, default `~/.uruk`; created with mode 0700. */
	home: string;
	socketPath: string;
	dbPath: string;
}

const configFile = z.strictObject({
	socket_path: z.string().min(1).optional(),
	db_path: z.string().min(1).optional(),
});

/**
 * Reads `$URUK_HOME/config.toml` (optional). Both keys are optional; relative
 * paths resolve against the home directory.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
	const home = resolve(env.URUK_HOME || join(homedir(), ".uruk"));
	const path = join(home, "config.toml");
	const file = existsSync(path) ? parseConfig(path) : {};
	return {
		home,
		socketPath: resolve(home, file.socket_path ?? "server.sock"),
		dbPath: resolve(home, file.db_path ?? "uruk.db"),
	};
}

function parseConfig(path: string): z.infer<typeof configFile> {
	let raw: unknown;
	try {
		raw = parse(readFileSync(path, "utf8"));
	} catch (err) {
		throw new Error(`invalid config ${path}: ${(err as Error).message}`);
	}
	const result = configFile.safeParse(raw);
	if (!result.success) {
		throw new Error(`invalid config ${path}: ${z.prettifyError(result.error)}`);
	}
	return result.data;
}
