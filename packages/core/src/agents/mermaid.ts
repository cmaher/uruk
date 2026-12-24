/**
 * Mermaid flowchart text for a work stream: tickets with children become
 * subgraphs, leaves become nodes, `blocks` edges run blocker --> blocked, and
 * each node is classed by its stream state.
 */
import type { StreamEdge, StreamNode, StreamState } from "./streams.js";

const CLASS_DEFS: Readonly<Record<StreamState, string>> = {
	done: "fill:#f3f4f6,stroke:#d1d5db,color:#9ca3af",
	in_progress: "fill:#dbeafe,stroke:#2563eb,color:#1e3a8a",
	in_review: "fill:#ede9fe,stroke:#7c3aed,color:#4c1d95",
	to_verify: "fill:#fef3c7,stroke:#d97706,color:#78350f",
	ready: "fill:#dcfce7,stroke:#16a34a,color:#14532d",
	blocked: "fill:#fee2e2,stroke:#dc2626,color:#7f1d1d",
	stale:
		"fill:#fef3c7,stroke:#d97706,stroke-width:3px,stroke-dasharray:5 3,color:#78350f",
};

/**
 * Characters that would end a quoted label, start an entity, inject markup,
 * or be rewritten by mermaid's pre-processing: `:` (style/classDef parsing
 * can cut an entity at its `;`, and `fa:` makes an icon) and `\` (`\n`
 * becomes a line break).
 */
const ENTITIES: Readonly<Record<string, string>> = {
	'"': "#quot;",
	"#": "#35;",
	"&": "#amp;",
	"<": "#lt;",
	">": "#gt;",
	"[": "#91;",
	"]": "#93;",
	"(": "#40;",
	")": "#41;",
	"{": "#123;",
	"}": "#125;",
	"|": "#124;",
	"`": "#96;",
	":": "#58;",
	"\\": "#92;",
};

/**
 * `text` safe inside a mermaid `"..."` label. Line breaks and control
 * characters (C0, C1, U+2028, U+2029) become one space: mermaid strips any
 * line starting with `%%` as a comment, which would cut the label open.
 */
export function escapeLabel(text: string): string {
	return text
		.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
		.replace(/["#&<>[\](){}|`:\\]/g, (c) => ENTITIES[c] ?? c);
}

/** A mermaid-safe node id: `t_` plus the ticket id with `-` as `_` (never a keyword). */
export function mermaidId(ticketId: string): string {
	return `t_${ticketId.replace(/[^A-Za-z0-9]/g, "_")}`;
}

function label(node: StreamNode): string {
	const holder = node.claim
		? ` · ${node.claim.name}${node.claim.stale ? " (stale)" : ""}`
		: "";
	return `"${escapeLabel(`${node.id} ${node.title}${holder}`)}"`;
}

/** The flowchart for a stream's nodes (tree order, root first) and edges. */
export function streamMermaid(stream: {
	nodes: readonly StreamNode[];
	edges: readonly StreamEdge[];
}): string {
	const children = new Map<string | null, StreamNode[]>();
	const ids = new Set(stream.nodes.map((n) => n.id));
	for (const node of stream.nodes) {
		// The root's parent (if any) lies outside the stream.
		const parent =
			node.parent !== null && ids.has(node.parent) ? node.parent : null;
		children.set(parent, [...(children.get(parent) ?? []), node]);
	}
	const lines = ["flowchart LR"];
	const leaves: StreamNode[] = [];
	const emit = (node: StreamNode, depth: number): void => {
		const pad = "  ".repeat(depth);
		const kids = children.get(node.id);
		if (!kids) {
			leaves.push(node);
			lines.push(`${pad}${mermaidId(node.id)}[${label(node)}]`);
			return;
		}
		lines.push(`${pad}subgraph ${mermaidId(node.id)}[${label(node)}]`);
		for (const kid of kids) emit(kid, depth + 1);
		lines.push(`${pad}end`);
	};
	for (const root of children.get(null) ?? []) emit(root, 1);
	for (const edge of stream.edges) {
		lines.push(`  ${mermaidId(edge.from)} --> ${mermaidId(edge.to)}`);
	}
	const used = new Set<StreamState>();
	for (const node of stream.nodes) {
		used.add(node.state);
		lines.push(`  class ${mermaidId(node.id)} ${node.state}`);
	}
	for (const [state, style] of Object.entries(CLASS_DEFS)) {
		if (used.has(state as StreamState)) {
			lines.push(`  classDef ${state} ${style}`);
		}
	}
	// Mermaid binds clicks to nodes only, not subgraphs.
	for (const node of leaves) {
		lines.push(`  click ${mermaidId(node.id)} href "/t/${node.id}"`);
	}
	return lines.join("\n");
}
