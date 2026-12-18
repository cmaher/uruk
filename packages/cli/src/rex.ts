/**
 * The Rex CLI, for `uruk dream start`: `$REX`, else `rex` on PATH. Always argv, never a shell.
 */
import { exec, executable, which } from "./bin.js";
import { FailedError, UsageError } from "./errors.js";

/** The rex binary; a usage error (exit 2) when there is none. */
export function rexBinary(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.REX;
	if (explicit !== undefined && explicit !== "") {
		if (!executable(explicit)) {
			throw new UsageError(`REX=${explicit} is not an executable file`);
		}
		return explicit;
	}
	const found = which("rex", env);
	if (found === undefined) {
		throw new UsageError(
			"rex not found: install Rex or set REX to the rex binary",
		);
	}
	return found;
}

/** Run `rex <args>` (with `--json` among them) and parse its stdout. */
export async function rexJson(bin: string, args: string[]): Promise<unknown> {
	const stdout = await exec(bin, args, { label: `rex ${args[0]}` });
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
