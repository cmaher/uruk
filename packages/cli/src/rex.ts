/**
 * The Rex CLI, for `uruk dream start`: `$REX`, else `rex` on PATH. Always argv, never a shell.
 */
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { FailedError, UsageError } from "./errors.js";

const run = promisify(execFile);

/** The rex binary; a usage error (exit 2) when there is none. */
export function rexBinary(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.REX;
	if (explicit !== undefined && explicit !== "") {
		if (!executable(explicit)) {
			throw new UsageError(`REX=${explicit} is not an executable file`);
		}
		return explicit;
	}
	for (const dir of (env.PATH ?? "").split(delimiter)) {
		const candidate = join(dir, "rex");
		if (dir !== "" && executable(candidate)) return candidate;
	}
	throw new UsageError(
		"rex not found: install Rex or set REX to the rex binary",
	);
}

function executable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Run `rex <args>` (with `--json` among them) and parse its stdout. */
export async function rexJson(bin: string, args: string[]): Promise<unknown> {
	let stdout: string;
	try {
		({ stdout } = await run(bin, args, { maxBuffer: 16 * 1024 * 1024 }));
	} catch (e) {
		const err = e as Error & { stderr?: string };
		const detail = err.stderr?.trim() || err.message;
		throw new FailedError(`rex ${args[0]} failed: ${detail}`);
	}
	try {
		return JSON.parse(stdout);
	} catch {
		throw new FailedError(`rex ${args[0]} printed no JSON: ${stdout.trim()}`);
	}
}

/** Whether `rex ls --json` lists a session labeled `label`. */
export function hasSession(ls: unknown, label: string): boolean {
	const sessions = (ls as { sessions?: unknown }).sessions;
	if (!Array.isArray(sessions)) {
		throw new FailedError("rex ls --json: no sessions list");
	}
	return sessions.some((s) => (s as { label?: unknown }).label === label);
}

/** The new block's ID from `rex run --json` (`.block_ids[0]`). */
export function newBlock(result: unknown): string {
	const ids = (result as { block_ids?: unknown }).block_ids;
	const id = Array.isArray(ids) ? ids[0] : undefined;
	if (typeof id !== "string" || id === "") {
		throw new FailedError("rex run --json: no block_ids");
	}
	return id;
}
