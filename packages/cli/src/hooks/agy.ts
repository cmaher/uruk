/**
 * agy (Antigravity CLI) hooks: `hooks.json` in a plugin directory
 * (`plugins/<name>/hooks.json`), keyed by hook name, then event. Format from
 * the "Lifecycle Hooks (`hooks.json`)" docs embedded in the agy binary
 * (~/.local/bin/agy, checked 2026-12-11).
 *
 * Mapping: SessionStart -> start; PreInvocation -> beat. agy has no session
 * end event (Stop ends a turn's execution loop), so sessions lapse by
 * staleness. PostToolUse is not used: its output only accepts
 * `overwriteResult`, so it cannot tell the agent a session was revived, and
 * PreInvocation already runs before every model call, after each tool round.
 *
 * Stdin: camelCase protojson with `conversationId`, `cwd`, `hookEventName`
 * (plus `workspacePaths`, `transcriptPath`, `invocationNum`, ...).
 * Stdout must be one JSON object, parsed strictly (unknown keys such as
 * `additionalContext` invalidate it): `{}` to say nothing, else
 * `{"injectSteps": [{"systemMessage": {"systemMessage": <text>}}]}`.
 * Process name: `agy`.
 */
import type { HarnessAdapter } from "./types.js";
import { field } from "./types.js";

export const agy: HarnessAdapter = {
	harness: "agy",
	processName: "agy",
	parse: (stdin) => ({
		harnessSessionId: field(stdin, "conversationId"),
		cwd: agyCwd(stdin),
		harnessEvent: field(stdin, "hookEventName"),
	}),
	render: (_input, lines) =>
		`${JSON.stringify(
			lines.length === 0
				? {}
				: {
						injectSteps: [
							{ systemMessage: { systemMessage: lines.join("\n") } },
						],
					},
		)}\n`,
};

/** `cwd`; the SessionStart docs list only `workspacePaths`, so fall back to the first. */
function agyCwd(stdin: unknown): string {
	const payload: { cwd?: unknown; workspacePaths?: unknown } =
		typeof stdin === "object" && stdin !== null ? stdin : {};
	const paths = payload.workspacePaths;
	if (
		payload.cwd === undefined &&
		Array.isArray(paths) &&
		typeof paths[0] === "string"
	) {
		return paths[0];
	}
	return field(stdin, "cwd");
}
