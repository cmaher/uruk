/**
 * Codex hooks (`hooks` is a stable feature in codex-cli 0.165.0;
 * learn.chatgpt.com/docs/hooks, checked 2026-12-11; config in
 * ~/.codex/hooks.json, same schema as Claude Code's).
 *
 * Mapping: SessionStart -> start; UserPromptSubmit, PostToolUse -> beat;
 * SessionEnd -> end (runs on archive/delete, normal exit, or 30 min idle;
 * 1 s default timeout, 3 s max). Stop is per turn, not per session: unmapped.
 *
 * Stdin: `session_id`, `cwd`, `hook_event_name`, `model`, `transcript_path`
 * plus event fields. Stdout: `hookSpecificOutput.additionalContext` with a
 * matching `hookEventName`; PostToolUse ignores plain stdout, so uruk always
 * writes the JSON form. Process name: `codex` (a native binary,
 * Caskroom/codex/<version>/bin/codex).
 */
import { parseSnakeCase, renderAdditionalContext } from "./claude.js";
import type { HarnessAdapter } from "./types.js";

export const codex: HarnessAdapter = {
	harness: "codex",
	processName: "codex",
	parse: parseSnakeCase,
	render: renderAdditionalContext,
};
