import { existsSync, readFileSync } from "node:fs";
import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { hookLogPath } from "./index.js";
import { useHookTest } from "./test-support.js";

const t = useHookTest("claude");
const AGENT = "a0000000000000001";

function workers(client: ReturnType<typeof t>["client"]) {
	return client
		.call(routes.listWorkers, { query: { all: "true" } })
		.then((r) => r.data);
}

test("SubagentStart starts a worker and tells the subagent its name", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	const out = await hook("claude", "worker-start", "claude-subagent-start");
	const parsed = JSON.parse(out).hookSpecificOutput;
	expect(parsed.hookEventName).toBe("SubagentStart");
	expect(parsed.additionalContext).toBe(
		"You are uruk worker claude@laptop#1/w1 (a subagent of claude@laptop#1). When you take a ticket: uruk ticket claim <id> --worker w1 (or uruk ticket update <id> --status in_progress --worker w1). Set --status to_verify when your work needs a human check; never close tickets you were not told to close.",
	);
	expect(await workers(client)).toMatchObject([
		{ name: "w1", harness_agent_id: AGENT, agent_type: "general-purpose" },
	]);
});

test("SubagentStart for an unknown session registers it first", async () => {
	const { hook, client } = t();
	await hook("claude", "worker-start", "claude-subagent-start");
	expect(await workers(client)).toHaveLength(1);
});

test("a subagent beat marks the worker and says nothing, leaving mail pending", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	await hook("claude", "worker-start", "claude-subagent-start");
	await client.call(routes.sendMessage, {
		body: { to: "claude@laptop#1", body: "for the main agent" },
	});
	expect(await hook("claude", "beat", "claude-subagent-post-tool-use")).toBe(
		"",
	);
	const inbox = await client.call(routes.sessionInbox, {
		params: { id: "1" },
		query: {},
	});
	expect(JSON.stringify(inbox.data)).toContain("for the main agent");
	const out = await hook("claude", "beat", "claude-post-tool-use");
	expect(out).toContain("for the main agent");
});

test("SubagentStop ends the worker; a late subagent beat does not revive it", async () => {
	const { hook, client } = t();
	await hook("claude", "start", "claude-session-start");
	await hook("claude", "worker-start", "claude-subagent-start");
	expect(await hook("claude", "worker-end", "claude-subagent-stop")).toBe("");
	expect(await hook("claude", "beat", "claude-subagent-post-tool-use")).toBe(
		"",
	);
	const [w] = await workers(client);
	expect(w?.ended_at).not.toBeNull();
});

test("SubagentStop for an unknown worker is logged, not thrown", async () => {
	const { hook, home } = t();
	await hook("claude", "start", "claude-session-start");
	expect(await hook("claude", "worker-end", "claude-subagent-stop")).toBe("");
	expect(existsSync(hookLogPath(home))).toBe(true);
	expect(readFileSync(hookLogPath(home), "utf8")).toContain("worker-end");
});

test("a main-agent beat is unchanged", async () => {
	const { hook } = t();
	await hook("claude", "start", "claude-session-start");
	expect(await hook("claude", "beat", "claude-post-tool-use")).toBe("");
});
