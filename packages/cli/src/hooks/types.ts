import type { AgentSession } from "@uruk/contract";

/**
 * What a hook does: register the session, heartbeat it, end it, or note that its turn ended
 * (`turn-end`: it waits at an empty prompt, so it can be woken); start or end a subagent worker.
 */
export const HOOK_EVENTS = [
	"start",
	"beat",
	"end",
	"turn-end",
	"worker-start",
	"worker-end",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export type Harness = AgentSession["harness"];

/** What a harness's hook stdin tells uruk. */
export interface HookInput {
	harnessSessionId: string;
	/** The agent's working directory (absolute). */
	cwd: string;
	/** The harness's own event name (e.g. `PostToolUse`), for output that must echo it. */
	harnessEvent: string;
	/** Set when the event comes from a subagent (Claude only): its harness agent id. */
	agentId?: string;
	agentType?: string;
}

/** One harness: how to read its hook stdin and write its hook stdout. */
export interface HarnessAdapter {
	harness: Harness;
	/** Basename of the harness process (`ps -o comm=`); the session's pid is the nearest such ancestor. */
	processName: string;
	/** Throws when the stdin JSON lacks what uruk needs. */
	parse(stdin: unknown): HookInput;
	/** Stdout for `lines` of context (none: nothing to tell the agent). */
	render(input: HookInput, lines: readonly string[]): string;
}

/** A string field of a hook payload; throws when missing or empty. */
export function field(stdin: unknown, key: string): string {
	const value =
		typeof stdin === "object" && stdin !== null
			? (stdin as Record<string, unknown>)[key]
			: undefined;
	if (typeof value !== "string" || value === "") {
		throw new Error(`hook input has no string \`${key}\``);
	}
	return value;
}

/** A string field of a hook payload, or undefined when absent, null or empty; another type throws. */
export function optionalField(stdin: unknown, key: string): string | undefined {
	const value =
		typeof stdin === "object" && stdin !== null
			? (stdin as Record<string, unknown>)[key]
			: undefined;
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string") {
		throw new Error(`hook input \`${key}\` is not a string`);
	}
	return value;
}
