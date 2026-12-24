import type {
	Activity,
	TicketClaim,
	TicketDetail,
	TicketEdge,
	TicketListItem,
} from "@uruk/contract";
import { fields, table } from "../../output.js";

/** `show`: header fields, body, metadata, activities, then edges (ur's layout). */
export function formatTicketDetail(
	t: TicketDetail,
	now: Date = new Date(),
	sessionWorkers = false,
): string {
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
			["Held by", t.claim ? heldBy(t.claim, now, sessionWorkers) : null],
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

/**
 * `<name> (last seen Nm ago[, stale])`, then `· worker w3 (Explore, active 2m
 * ago[, quiet])` when the claim has a worker, `· no worker` when it has none
 * but the session has live workers (`sessionWorkers`).
 */
export function heldBy(
	claim: TicketClaim,
	now: Date,
	sessionWorkers = false,
): string {
	const held = `${claim.name} (last seen ${minutesAgo(claim.last_seen_at, now)}${claim.stale ? ", stale" : ""})`;
	const w = claim.worker;
	if (w) {
		const active = minutesAgo(w.last_seen_at, now).replace(/^/, "active ");
		return `${held} · worker ${w.name} (${w.agent_type ? `${w.agent_type}, ` : ""}${active}${w.quiet ? ", quiet" : ""})`;
	}
	return sessionWorkers ? `${held} · no worker` : held;
}

/** `Nm ago`, never negative (clocks may disagree with a remote server). */
export function minutesAgo(at: string, now: Date): string {
	const minutes = Math.max(
		0,
		Math.floor((now.getTime() - Date.parse(at)) / 60000),
	);
	return `${minutes}m ago`;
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
