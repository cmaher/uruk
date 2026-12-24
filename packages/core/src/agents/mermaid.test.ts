import { describe, expect, test } from "vitest";
import { escapeLabel, mermaidId, streamMermaid } from "./mermaid.js";
import type { TicketClaim } from "./presence.js";
import type { StreamNode } from "./streams.js";

function claim(session: number, stale = false): TicketClaim {
	return {
		session,
		name: `claude@laptop#${session}`,
		harness: "claude",
		host: "laptop",
		last_seen_at: "2026-01-01T00:00:00.000Z",
		stale,
		worker: null,
	};
}

function node(
	id: string,
	title: string,
	state: StreamNode["state"],
	parent: string | null,
	holder: TicketClaim | null = null,
): StreamNode {
	const status =
		state === "done"
			? "closed"
			: state === "stale"
				? "in_progress"
				: state === "ready" || state === "blocked"
					? "open"
					: state;
	return { id, title, status, state, parent, claim: holder };
}

describe("streamMermaid", () => {
	test("subgraphs, every state, edges, escaping and clicks", () => {
		const text = streamMermaid({
			nodes: [
				node("gs-1", "Epic", "in_progress", null, claim(1)),
				node("gs-2", "Done", "done", "gs-1"),
				node(
					"gs-3",
					'Fix "quotes" [x] #3 <b>',
					"in_progress",
					"gs-1",
					claim(2),
				),
				node("gs-4", "Sub-epic", "ready", "gs-1"),
				node("gs-5", "Waits (a|b)", "blocked", "gs-4"),
				node("gs-6", "end", "in_review", "gs-4"),
				node("gs-7", "Abandoned", "stale", "gs-1", claim(3, true)),
			],
			edges: [
				{ from: "gs-3", to: "gs-5" },
				{ from: "gs-6", to: "gs-7" },
			],
		});
		expect(text).toMatchInlineSnapshot(`
			"flowchart LR
			  subgraph t_gs_1["gs-1 Epic · claude@laptop#35;1"]
			    t_gs_2["gs-2 Done"]
			    t_gs_3["gs-3 Fix #quot;quotes#quot; #91;x#93; #35;3 #lt;b#gt; · claude@laptop#35;2"]
			    subgraph t_gs_4["gs-4 Sub-epic"]
			      t_gs_5["gs-5 Waits #40;a#124;b#41;"]
			      t_gs_6["gs-6 end"]
			    end
			    t_gs_7["gs-7 Abandoned · claude@laptop#35;3 #40;stale#41;"]
			  end
			  t_gs_3 --> t_gs_5
			  t_gs_6 --> t_gs_7
			  class t_gs_1 in_progress
			  class t_gs_2 done
			  class t_gs_3 in_progress
			  class t_gs_4 ready
			  class t_gs_5 blocked
			  class t_gs_6 in_review
			  class t_gs_7 stale
			  classDef done fill:#f3f4f6,stroke:#d1d5db,color:#9ca3af
			  classDef in_progress fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
			  classDef in_review fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
			  classDef ready fill:#dcfce7,stroke:#16a34a,color:#14532d
			  classDef blocked fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
			  classDef stale fill:#fef3c7,stroke:#d97706,stroke-width:3px,stroke-dasharray:5 3,color:#78350f
			  click t_gs_2 href "/t/gs-2"
			  click t_gs_3 href "/t/gs-3"
			  click t_gs_5 href "/t/gs-5"
			  click t_gs_6 href "/t/gs-6"
			  click t_gs_7 href "/t/gs-7""
		`);
	});

	test("a lone ticket is a single node; only used classes are defined", () => {
		expect(
			streamMermaid({
				nodes: [node("ur-9", "Solo", "ready", null)],
				edges: [],
			}),
		).toMatchInlineSnapshot(`
			"flowchart LR
			  t_ur_9["ur-9 Solo"]
			  class t_ur_9 ready
			  classDef ready fill:#dcfce7,stroke:#16a34a,color:#14532d
			  click t_ur_9 href "/t/ur-9""
		`);
	});

	test("to_verify has its own amber style", () => {
		const text = streamMermaid({
			nodes: [node("gs-1", "x", "to_verify", null)],
			edges: [],
		});
		expect(text).toContain(
			"classDef to_verify fill:#fef3c7,stroke:#d97706,color:#78350f",
		);
	});

	test("a root whose parent lies outside the stream is still drawn", () => {
		const text = streamMermaid({
			nodes: [node("gs-2", "Child root", "ready", "gs-1")],
			edges: [],
		});
		expect(text).toContain('t_gs_2["gs-2 Child root"]');
	});

	test("escapeLabel leaves no raw quote, bracket, hash or angle bracket", () => {
		const out = escapeLabel('a"b[c]d#e<f>g&h{i}`j\nk');
		expect(out).not.toMatch(/["[\]<>{}`\n]/);
		expect(out.replace(/#(\w+);/g, "")).not.toContain("#");
		expect(out).toBe(
			"a#quot;b#91;c#93;d#35;e#lt;f#gt;g#amp;h#123;i#125;#96;j k",
		);
	});

	test("line breaks and control characters fold to a space, so %% never starts a line", () => {
		expect(escapeLabel("x\u2028%% y")).toBe("x %% y");
		expect(escapeLabel("\u2029 %%")).toBe("  %%");
		expect(escapeLabel("a\r\n\u0085b\tc\u0001d\u009fe")).toBe("a b c d e");
		const text = streamMermaid({
			nodes: [
				node("gs-1", "x\u2028%% y", "ready", null, {
					...claim(1),
					name: "claude@h\u2029 %%#1",
				}),
			],
			edges: [],
		});
		expect(text.split(/\r\n|[\r\n\u0085\u2028\u2029]/)).toHaveLength(
			text.split("\n").length,
		);
		for (const line of text.split("\n")) expect(line).not.toMatch(/^\s*%%/);
	});

	test("colons are escaped, so fa: icons and style parsing leave labels alone", () => {
		expect(escapeLabel("fa:fa-car a:b")).toBe("fa#58;fa-car a#58;b");
	});

	test("backslashes are escaped, so a literal \\n is not a line break", () => {
		expect(escapeLabel("a\\nb")).toBe("a#92;nb");
	});

	test("ids are prefixed, so keywords and hyphenated keys stay distinct", () => {
		expect(mermaidId("end-1")).toBe("t_end_1");
		expect(mermaidId("my-proj-12")).toBe("t_my_proj_12");
	});
});
