import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { agy } from "./agy.js";
import { useHookTest } from "./test-support.js";

const t = useHookTest("agy");

test("agy: SessionStart injects a system message; PreInvocation beats with an empty object", async () => {
	const { hook, client, work } = t();
	const start = JSON.parse(await hook("agy", "start", "agy-session-start")) as {
		injectSteps: { systemMessage: { systemMessage: string } }[];
	};
	expect(start.injectSteps).toHaveLength(1);
	expect(start.injectSteps[0]?.systemMessage.systemMessage).toMatch(
		/^You are uruk agent session agy@mini#1\.\nIt holds no tickets\.\n/,
	);
	expect(await hook("agy", "beat", "agy-pre-invocation")).toBe("{}\n");
	const [session] = (
		await client.call(routes.listSessions, { query: { all: "true" } })
	).data;
	expect(session).toMatchObject({
		harness: "agy",
		harness_session_id: "ec33ebf9-0cba-4100-8142-c61503f6c587",
		cwd: work,
		pid: 4242,
	});
});

test("agy: cwd falls back to the first workspace path", () => {
	expect(
		agy.parse({
			conversationId: "c",
			hookEventName: "SessionStart",
			workspacePaths: ["/ws"],
		}).cwd,
	).toBe("/ws");
	expect(() => agy.parse({ conversationId: "c", hookEventName: "X" })).toThrow(
		"hook input has no string `cwd`",
	);
});
