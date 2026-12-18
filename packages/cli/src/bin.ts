/** External programs (git, gh, rex, tailscale, the browser opener): argv only, never a shell. */
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { FailedError } from "./errors.js";

export interface ExecOptions {
	cwd?: string;
	/** Kill the program after this long; the failure says it did not answer. */
	timeoutMs?: number;
	/** How the failure names the call (default: the program and its first argument). */
	label?: string;
	/** The whole environment (default: this process's). */
	env?: NodeJS.ProcessEnv;
}

/**
 * Runs `program` with `args`; resolves to its stdout. A non-zero exit or a
 * timeout is a `FailedError` "<label> failed: <stderr, else stdout, else why>".
 */
export function exec(
	program: string,
	args: readonly string[],
	opts: ExecOptions = {},
): Promise<string> {
	const label = opts.label ?? `${program} ${args[0] ?? ""}`;
	return new Promise((resolve, reject) => {
		execFile(
			program,
			args,
			{
				cwd: opts.cwd,
				env: opts.env,
				maxBuffer: 64 * 1024 * 1024,
				timeout: opts.timeoutMs ?? 0,
			},
			(err, stdout, stderr) => {
				if (!err) return resolve(stdout);
				const detail =
					err.killed && opts.timeoutMs !== undefined
						? `no answer within ${opts.timeoutMs / 1000}s`
						: (stderr || stdout || err.message).trim();
				reject(new FailedError(`${label} failed: ${detail}`));
			},
		);
	});
}

/** The first executable `name` on `env.PATH`, then among `extra` paths; undefined if none. */
export function which(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	extra: string[] = [],
): string | undefined {
	const candidates = (env.PATH ?? "")
		.split(delimiter)
		.filter(Boolean)
		.map((dir) => join(dir, name));
	return [...candidates, ...extra].find(executable);
}

export function executable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
