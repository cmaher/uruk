/**
 * Claude Code hooks (code.claude.com/docs/en/hooks, checked 2026-12-11).
 *
 * Mapping: SessionStart -> start; UserPromptSubmit, PostToolUse -> beat;
 * Stop -> turn-end (the main agent's turn finished; it waits at an empty prompt, and a
 * session blocked on a dialog or question never gets one); SessionEnd -> end; SubagentStart -> worker-start; SubagentStop ->
 * worker-end.
 *
 * Stdin: one JSON object with `session_id`, `cwd`, `hook_event_name` (plus
 * event fields such as `source`, `prompt`, `tool_name`, `reason`). Inside a
 * subagent (SubagentStart, SubagentStop and its PostToolUse) it also has
 * `agent_id` and `agent_type`; the main agent's events have neither. The
 * Agent tool's `tool_response.agentId` equals the hook's `agent_id` (checked
 * 2026-12-24). Order: the orchestrator's Agent PostToolUse fires before
 * SubagentStart, and the subagent's last PostToolUse after SubagentStop.
 * SubagentStart's additionalContext reaches the subagent.
 * Stdout: `{"hookSpecificOutput": {"hookEventName": <event>,
 * "additionalContext": <text>}}`, injected as a system reminder for
 * SessionStart, UserPromptSubmit and PostToolUse. SessionEnd output is
 * ignored (side effects only, 1.5 s budget). Process name: `claude`.
 */
import type { HarnessAdapter, HookInput } from "./types.js";
import { field, optionalField } from "./types.js";

/** Parses the snake_case stdin Claude Code and Codex share. */
export function parseSnakeCase(stdin: unknown): HookInput {
	return {
		harnessSessionId: field(stdin, "session_id"),
		cwd: field(stdin, "cwd"),
		harnessEvent: field(stdin, "hook_event_name"),
	};
}

/** Claude's stdin: the shared fields plus the subagent's `agent_id` / `agent_type`. */
export function parseClaude(stdin: unknown): HookInput {
	return {
		...parseSnakeCase(stdin),
		agentId: optionalField(stdin, "agent_id"),
		agentType: optionalField(stdin, "agent_type"),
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
	parse: parseClaude,
	render: renderAdditionalContext,
};
