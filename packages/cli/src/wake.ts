/**
 * Wakes idle sessions the server picked (`wake` in send and queue-add replies): types a line into
 * the session's Rex pane and presses enter, so its UserPromptSubmit hook delivers the mail.
 */
import type { WakeTarget } from "@uruk/contract";
import { exec } from "./bin.js";
import type { Ctx } from "./context.js";
import { wakeIdle } from "./remote.js";
import { rexBinary } from "./rex.js";
import { localHost } from "./session.js";

export const WAKE_TEXT = "uruk: you have new mail or queue work";

export interface WakeDeps {
	/** Runs rex with these args (default: `$REX`/PATH, argv only). */
	rex(args: string[]): Promise<void>;
	host: string;
	/** Whether the harness process is still there. */
	alive(pid: number): boolean;
	warn(line: string): void;
}

export function defaultWakeDeps(
	env: NodeJS.ProcessEnv = process.env,
): WakeDeps {
	return {
		rex: async (args) => {
			await exec(rexBinary(env), args, { label: "rex", timeoutMs: 5000 });
		},
		host: localHost(),
		alive: (pid) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch (err) {
				return (err as NodeJS.ErrnoException).code === "EPERM";
			}
		},
		warn: (line) => console.error(line),
	};
}

/** The `wake` field of a send or queue-add request: this host, unless `wake_idle` is off. */
export function wakeRequest(ctx: Ctx): { host: string } | undefined {
	return wakeIdle(ctx.target()) ? { host: localHost() } : undefined;
}

/**
 * Wakes each target on this host whose process is alive; a failure is one warning, never an
 * error. A reply with no `wake` (an older server) wakes nobody.
 */
export async function wakeTargets(
	targets: readonly WakeTarget[] | undefined,
	deps: WakeDeps = defaultWakeDeps(),
): Promise<void> {
	for (const target of targets ?? []) {
		if (target.host !== deps.host || !deps.alive(target.pid)) continue;
		const server = target.rex_server ? ["-S", target.rex_server] : [];
		try {
			await deps.rex([...server, "send", "-b", target.rex_block, WAKE_TEXT]);
			await deps.rex([...server, "send-key", "-b", target.rex_block, "enter"]);
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			deps.warn(`warning: could not wake ${target.name}: ${why}`);
		}
	}
}
