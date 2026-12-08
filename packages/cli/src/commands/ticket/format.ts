import type {
	Activity,
	TicketDetail,
	TicketEdge,
	TicketListItem,
} from "@uruk/contract";
import { fields, table } from "../../output.js";

/** `show`: header fields, body, metadata, activities, then edges (ur's layout). */
export function formatTicketDetail(t: TicketDetail): string {
	const sections = [
		fields([
			["ID", t.id],
			["Project", t.project],
			["Title", t.title],
			["Type", t.type],
			["Status", t.status],
			["Priority", t.priority],
			["Parent", t.parent],
			["Repo", t.repo],
			["Feature", t.feature],
			["Branch", t.branch],
			[
				"Children",
				t.children_total
					? `${t.children_closed}/${t.children_total} closed`
					: null,
			],
			["Blocked", t.blocked ? "yes" : null],
			["Created", t.created_at],
			["Updated", t.updated_at],
		]),
	];
	if (t.body) sections.push(t.body);
	const meta = Object.entries(t.meta);
	if (meta.length) {
		sections.push(
			["Metadata:", ...meta.map(([k, v]) => `  ${k}: ${v}`)].join("\n"),
		);
	}
	if (t.activities.length) {
		sections.push(
			[
				"Activity:",
				...t.activities.map(
					(a) => `  [${a.timestamp}] ${a.author}: ${a.message}`,
				),
			].join("\n"),
		);
	}
	sections.push(...formatEdges(t.edges));
	return sections.join("\n\n");
}

function formatEdges(edges: readonly TicketEdge[]): string[] {
	const groups: [string, (e: TicketEdge) => boolean][] = [
		["Blocks:", (e) => e.kind === "blocks" && e.direction === "outgoing"],
		["Blocked by:", (e) => e.kind === "blocks" && e.direction === "incoming"],
		["Related to:", (e) => e.kind === "relates_to"],
	];
	return groups.flatMap(([title, match]) => {
		const others = edges.filter(match).map((e) => `  ${e.other}`);
		return others.length ? [[title, ...others].join("\n")] : [];
	});
}

/** `list`/`ready`: aligned table; tree listings indent titles by depth. */
export function formatTicketList(tickets: readonly TicketListItem[]): string {
	if (tickets.length === 0) return "No tickets found.";
	const rows = tickets.map((t) => [
		t.id,
		t.type,
		t.status + (t.blocked && t.status !== "closed" ? " (blocked)" : ""),
		String(t.priority),
		"  ".repeat(t.depth ?? 0) + t.title,
	]);
	return `${table(["ID", "TYPE", "STATUS", "PRI", "TITLE"], rows)}\n\n${tickets.length} ticket(s)`;
}

export function formatActivities(
	id: string,
	activities: readonly Activity[],
): string {
	if (activities.length === 0) return `No activities found for ${id}.`;
	return activities
		.map((a) =>
			[
				`[${a.timestamp}] ${a.author}: ${a.message}`,
				...Object.entries(a.meta).map(([k, v]) => `  ${k}: ${v}`),
			].join("\n"),
		)
		.join("\n");
}
