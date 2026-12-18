/**
 * Claude Code hooks (code.claude.com/docs/en/hooks, checked 2026-12-11).
 *
 * Mapping: SessionStart -> start; UserPromptSubmit, PostToolUse -> beat;
 * SessionEnd -> end.
 *
 * Stdin: one JSON object with `session_id`, `cwd`, `hook_event_name` (plus
 * event fields such as `source`, `prompt`, `tool_name`, `reason`).
 * Stdout: `{"hookSpecificOutput": {"hookEventName": <event>,
 * "additionalContext": <text>}}`, injected as a system reminder for
 * SessionStart, UserPromptSubmit and PostToolUse. SessionEnd output is
 * ignored (side effects only, 1.5 s budget). Process name: `claude`.
 */
import type { HarnessAdapter, HookInput } from "./types.js";
import { field } from "./types.js";

/** Parses the snake_case stdin Claude Code and Codex share. */
export function parseSnakeCase(stdin: unknown): HookInput {
	return {
		harnessSessionId: field(stdin, "session_id"),
		cwd: field(stdin, "cwd"),
		harnessEvent: field(stdin, "hook_event_name"),
	};
}

/** `hookSpecificOutput.additionalContext`, or nothing when there is nothing to say. */
export function renderAdditionalContext(
	input: HookInput,
	lines: readonly string[],
): string {
	if (lines.length === 0) return "";
	return `${JSON.stringify({
		hookSpecificOutput: {
			hookEventName: input.harnessEvent,
			additionalContext: lines.join("\n"),
		},
	})}\n`;
}

export const claude: HarnessAdapter = {
	harness: "claude",
	processName: "claude",
	parse: parseSnakeCase,
	render: renderAdditionalContext,
};
