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
 * Reads `$URUK_HOME/config.toml` (optional). Both keys are optional; `~/`
 * expands to the user's home and other relative paths resolve against
 * `$URUK_HOME`.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
	const home = resolve(env.URUK_HOME || join(homedir(), ".uruk"));
	const path = join(home, "config.toml");
	const file = existsSync(path) ? parseConfig(path) : {};
	return {
		home,
		socketPath: configPath(home, file.socket_path ?? "server.sock"),
		dbPath: configPath(home, file.db_path ?? "uruk.db"),
	};
}

/** `~/…` is under the user's home directory; other relative paths are under `home`. */
function configPath(home: string, value: string): string {
	if (value === "~" || value.startsWith("~/")) {
		return join(homedir(), value.slice(1));
	}
	return resolve(home, value);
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
