import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { useHookTest } from "./test-support.js";

const t = useHookTest("codex");

test("Codex: SessionStart registers, UserPromptSubmit/PostToolUse beat silently, SessionEnd ends", async () => {
	const { hook, client } = t();
	const start = JSON.parse(
		await hook("codex", "start", "codex-session-start"),
	) as {
		hookSpecificOutput: { hookEventName: string; additionalContext: string };
	};
	expect(start.hookSpecificOutput.hookEventName).toBe("SessionStart");
	expect(start.hookSpecificOutput.additionalContext).toMatch(
		/^You are uruk agent session codex@laptop#1\.\nIt holds no tickets\.\n/,
	);
	expect(await hook("codex", "beat", "codex-user-prompt-submit")).toBe("");
	expect(await hook("codex", "beat", "codex-post-tool-use")).toBe("");
	const [session] = (
		await client.call(routes.listSessions, { query: { all: "true" } })
	).data;
	expect(session).toMatchObject({
		harness: "codex",
		harness_session_id: "019b0c3e-7d41-7c22-9a1f-5e2d8c4b6a10",
		pid: 4242,
	});
	expect(await hook("codex", "end", "codex-session-end")).toBe("");
	expect(
		(await client.call(routes.listSessions, { query: { all: "true" } })).data,
	).toEqual([]);
});

test("Codex: a beat that registers answers with the PostToolUse JSON form", async () => {
	const { hook } = t();
	const out = JSON.parse(
		await hook("codex", "beat", "codex-post-tool-use"),
	) as {
		hookSpecificOutput: { hookEventName: string };
	};
	expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
});

test("Codex: a beat injects mail as PostToolUse additionalContext", async () => {
	const { hook, client } = t();
	await hook("codex", "start", "codex-session-start");
	await client.call(routes.sendMessage, {
		body: { to: "codex@laptop#1", body: "please rebase" },
	});
	expect(await hook("codex", "beat", "codex-post-tool-use")).toBe(
		`${JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "PostToolUse",
				additionalContext: "[uruk mail] from human: please rebase",
			},
		})}\n`,
	);
	expect(await hook("codex", "beat", "codex-post-tool-use")).toBe("");
});
