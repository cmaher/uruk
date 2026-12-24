/**
 * Wakes idle sessions the server picked (`wake` in send and queue-add replies): types a line into
 * the session's Rex pane and presses enter, so its UserPromptSubmit hook delivers the mail.
 */
import type { WakeTarget } from "@uruk/contract";
import { loadConfig } from "@uruk/server/config";
import { exec } from "./bin.js";
import { rexBinary } from "./rex.js";
import { localHost } from "./session.js";

export const WAKE_TEXT = "uruk: you have new mail or queue work";

export interface WakeDeps {
	/** Runs rex with these args (default: `$REX`/PATH, argv only). */
	rex(args: string[]): Promise<void>;
	host: string;
	/** `[agents] wake_idle` (default true). */
	enabled: boolean;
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
		get enabled() {
			return loadConfig(env).wakeIdle;
		},
		warn: (line) => console.error(line),
	};
}

/** Wakes each target on this host; a failure is one warning, never an error. */
export async function wakeTargets(
	targets: readonly WakeTarget[],
	deps: WakeDeps = defaultWakeDeps(),
): Promise<void> {
	if (targets.length === 0) return;
	try {
		if (!deps.enabled) return;
	} catch (err) {
		deps.warn(`warning: could not read wake_idle: ${reason(err)}`);
		return;
	}
	for (const target of targets) {
		if (target.host !== deps.host) continue;
		const server = target.rex_server ? ["-S", target.rex_server] : [];
		try {
			await deps.rex([...server, "send", "-b", target.rex_block, WAKE_TEXT]);
			await deps.rex([...server, "send-key", "-b", target.rex_block, "enter"]);
		} catch (err) {
			deps.warn(`warning: could not wake ${target.name}: ${reason(err)}`);
		}
	}
}

function reason(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
