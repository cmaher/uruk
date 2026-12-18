import { generateNKeysBetween } from "fractional-indexing";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { EDGE_KINDS, type EdgeKind } from "../model.js";
import type { ProjectManager } from "../projects.js";
import type { TicketManager } from "../tickets/manager.js";
import { allocateSeq, insertAlias } from "../tickets/queries.js";
import {
	lineError,
	parseUrExport,
	type UrExport,
	type UrTicket,
} from "./ur-records.js";

const RELATES_TO: EdgeKind = "relates_to";
const TICKET_ENTITY = "ticket";
const ACTIVITY_ENTITY = "activity";

/** Records written per kind (a type, so it fits the contract's count records). */
export type ImportedCounts = {
	projects: number;
	tickets: number;
	edges: number;
	meta: number;
	activities: number;
};

/** Records (or ticket fields) left behind per reason. */
export type SkippedCounts = {
	/** Tickets whose non-default ur lifecycle state was dropped. */
	lifecycle: number;
	ticket_comments: number;
	/** Edges of kinds uruk does not have (e.g. `follow_up`) or from a ticket to itself. */
	edges_other: number;
	/** Edges naming a ticket absent from the export. */
	edges_missing: number;
	/** Repeats of an imported edge (including a `relates_to` seen from both ends). */
	edges_duplicate: number;
	/** Meta on entities other than tickets and activities. */
	meta_other: number;
	/** Meta naming a ticket or activity absent from the export. */
	meta_missing: number;
	/** Activities on a ticket absent from the export. */
	activities_missing: number;
	/** Parent IDs naming a ticket absent from the export (imported as roots). */
	parents_missing: number;
	/** Records of unknown `_kind`. */
	kinds_other: number;
};

export interface ImportResult {
	imported: ImportedCounts;
	skipped: SkippedCounts;
}

/** One-shot import of `ur ticket export` JSONL; every ur ID stays resolvable as an alias. */
export class ImportManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
		private readonly tickets: TicketManager,
	) {}

	/**
	 * Imports everything in one transaction: any failure leaves the DB unchanged.
	 * A ur ID that already resolves (a re-import) is a `conflict`.
	 */
	importUr(jsonl: string): ImportResult {
		const data = parseUrExport(jsonl);
		return this.db.transaction(() => this.write(data))();
	}

	private write(data: UrExport): ImportResult {
		const imported: ImportedCounts = {
			projects: 0,
			tickets: 0,
			edges: 0,
			meta: 0,
			activities: 0,
		};
		const skipped: SkippedCounts = {
			lifecycle: data.tickets.filter((t) => t.hasLifecycle).length,
			ticket_comments: data.ticketComments,
			edges_other: 0,
			edges_missing: 0,
			edges_duplicate: 0,
			meta_other: 0,
			meta_missing: 0,
			activities_missing: 0,
			parents_missing: 0,
			kinds_other: data.otherKinds,
		};
		const byUrId = this.assertNew(data.tickets);
		imported.projects = this.addProjects(data.tickets);
		const ids = this.insertTickets(data.tickets, byUrId, skipped);
		imported.tickets = ids.size;
		this.insertEdges(data, ids, imported, skipped);
		this.insertMetaAndActivities(data, ids, imported, skipped);
		return { imported, skipped };
	}

	/** Rejects duplicate IDs in the export and IDs uruk already knows. */
	private assertNew(tickets: UrTicket[]): Map<string, UrTicket> {
		const byUrId = new Map<string, UrTicket>();
		for (const ticket of tickets) {
			if (byUrId.has(ticket.id)) {
				throw lineError(ticket.line, `duplicate ticket ${ticket.id}`);
			}
			byUrId.set(ticket.id, ticket);
			this.assertUnknown(ticket.id);
		}
		return byUrId;
	}

	/** A ur ID that is already an alias was imported before; a live ID belongs to a uruk ticket. */
	private assertUnknown(urId: string): void {
		const alias = this.db
			.prepare("SELECT 1 FROM ticket_alias WHERE alias = ?")
			.get(urId);
		if (alias !== undefined) {
			throw new UrukError(
				"conflict",
				`ticket ${urId} was already imported; this export was imported before`,
			);
		}
		try {
			this.tickets.resolve(urId);
		} catch (err) {
			if (err instanceof UrukError && err.code === "not_found") return;
			throw err;
		}
		throw new UrukError(
			"conflict",
			`ur ticket ${urId} collides with existing uruk ticket ${urId}`,
		);
	}

	/** Creates missing projects (key = name = the ur project key). */
	private addProjects(tickets: UrTicket[]): number {
		let added = 0;
		for (const key of new Set(tickets.map((t) => t.project))) {
			if (this.projects.find(key)) continue;
			try {
				this.projects.add({ key });
			} catch (err) {
				if (!(err instanceof UrukError)) throw err;
				throw new UrukError(err.code, `ur project ${key}: ${err.message}`);
			}
			added += 1;
		}
		return added;
	}

	/**
	 * Inserts parents before children (so `parent_id` is set at insert) with
	 * placeholder negative seqs and the ur ID as alias, then hands out real seqs
	 * in `created_at` order. Aliases exist first so `allocateSeq` skips any seq
	 * that would spell a numeric ur ID. Returns ur ID → internal ID.
	 */
	private insertTickets(
		tickets: UrTicket[],
		byUrId: Map<string, UrTicket>,
		skipped: SkippedCounts,
	): Map<string, number> {
		const chronological = [...tickets].sort((a, b) =>
			a.createdAt === b.createdAt
				? a.line - b.line
				: a.createdAt < b.createdAt
					? -1
					: 1,
		);
		const parentOf = (t: UrTicket) =>
			t.parentId !== null && byUrId.has(t.parentId) ? t.parentId : null;
		skipped.parents_missing = tickets.filter(
			(t) => t.parentId !== null && parentOf(t) === null,
		).length;
		const ranks = this.ranks(chronological, parentOf);
		const projectIds = new Map(
			tickets.map((t) => [t.project, this.projects.row(t.project).id]),
		);
		const insert = this.db.prepare(
			`INSERT INTO ticket (project_id, seq, parent_id, type, status, priority, rank,
			  title, body, branch, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const ids = new Map<string, number>();
		for (const t of parentsFirst(chronological, parentOf)) {
			const parent = parentOf(t);
			const result = insert.run(
				projectIds.get(t.project),
				-(ids.size + 1),
				parent === null ? null : ids.get(parent),
				t.type,
				t.status,
				t.priority,
				ranks.get(t.id),
				t.title,
				t.body,
				t.branch,
				t.createdAt,
				t.updatedAt,
			);
			const id = Number(result.lastInsertRowid);
			ids.set(t.id, id);
			insertAlias(this.db, t.id, id);
		}
		const setSeq = this.db.prepare("UPDATE ticket SET seq = ? WHERE id = ?");
		for (const t of chronological) {
			const projectId = projectIds.get(t.project) as number;
			setSeq.run(allocateSeq(this.db, projectId), ids.get(t.id));
		}
		return ids;
	}

	/** Ranks per sibling group in `created_at` order; roots go after existing roots. */
	private ranks(
		chronological: UrTicket[],
		parentOf: (t: UrTicket) => string | null,
	): Map<string, string> {
		const groups = new Map<string | null, string[]>();
		for (const t of chronological) {
			const parent = parentOf(t);
			const members = groups.get(parent);
			if (members) members.push(t.id);
			else groups.set(parent, [t.id]);
		}
		const lastRoot = (
			this.db
				.prepare("SELECT max(rank) AS rank FROM ticket WHERE parent_id IS NULL")
				.get() as { rank: string | null }
		).rank;
		const ranks = new Map<string, string>();
		for (const [parent, members] of groups) {
			const keys = generateNKeysBetween(
				parent === null ? lastRoot : null,
				null,
				members.length,
			);
			for (const [i, urId] of members.entries()) {
				ranks.set(urId, keys[i] as string);
			}
		}
		return ranks;
	}

	private insertEdges(
		data: UrExport,
		ids: Map<string, number>,
		imported: ImportedCounts,
		skipped: SkippedCounts,
	): void {
		const insert = this.db.prepare(
			"INSERT OR IGNORE INTO edge (source_id, target_id, kind) VALUES (?, ?, ?)",
		);
		for (const edge of data.edges) {
			const source = ids.get(edge.source_id);
			const target = ids.get(edge.target_id);
			if (
				!(EDGE_KINDS as readonly string[]).includes(edge.kind) ||
				edge.source_id === edge.target_id
			) {
				skipped.edges_other += 1;
			} else if (source === undefined || target === undefined) {
				skipped.edges_missing += 1;
			} else {
				// Links are stored once, lower internal ID first (as GraphManager does).
				const pair =
					edge.kind === RELATES_TO && target < source
						? [target, source]
						: [source, target];
				if (insert.run(...pair, edge.kind).changes === 0) {
					skipped.edges_duplicate += 1;
				} else {
					imported.edges += 1;
				}
			}
		}
	}

	/** Ticket meta rows, and activity meta folded into each activity's `meta_json`. */
	private insertMetaAndActivities(
		data: UrExport,
		ids: Map<string, number>,
		imported: ImportedCounts,
		skipped: SkippedCounts,
	): void {
		const insertMeta = this.db.prepare(
			"INSERT INTO meta (ticket_id, key, value) VALUES (?, ?, ?)",
		);
		const activityMeta = new Map<string, Record<string, string>>();
		const seen = new Set<string>();
		for (const m of data.meta) {
			const slot = JSON.stringify([m.entity_type, m.entity_id, m.key]);
			if (seen.has(slot)) {
				throw lineError(
					m.line,
					`duplicate meta key ${m.key} on ${m.entity_type} ${m.entity_id}`,
				);
			}
			seen.add(slot);
			if (m.entity_type === ACTIVITY_ENTITY) {
				activityMeta.set(m.entity_id, {
					...activityMeta.get(m.entity_id),
					[m.key]: m.value,
				});
			} else if (m.entity_type !== TICKET_ENTITY) {
				skipped.meta_other += 1;
			} else if (!ids.has(m.entity_id)) {
				skipped.meta_missing += 1;
			} else {
				insertMeta.run(ids.get(m.entity_id), m.key, m.value);
				imported.meta += 1;
			}
		}
		const insertActivity = this.db.prepare(
			"INSERT INTO activity (ticket_id, timestamp, author, message, meta_json) VALUES (?, ?, ?, ?, ?)",
		);
		const attached = new Set<string>();
		for (const a of data.activities) {
			const ticketId = ids.get(a.ticket_id);
			if (ticketId === undefined) {
				skipped.activities_missing += 1;
				continue;
			}
			const meta = activityMeta.get(a.id) ?? {};
			insertActivity.run(
				ticketId,
				a.timestamp,
				a.author,
				a.message,
				JSON.stringify(meta),
			);
			imported.activities += 1;
			imported.meta += Object.keys(meta).length;
			attached.add(a.id);
		}
		for (const [activityId, meta] of activityMeta) {
			if (!attached.has(activityId)) {
				skipped.meta_missing += Object.keys(meta).length;
			}
		}
	}
}

/**
 * `tickets` reordered so each parent precedes its children, otherwise keeping
 * the given order. A parent cycle is `invalid_argument`.
 */
function parentsFirst(
	tickets: UrTicket[],
	parentOf: (t: UrTicket) => string | null,
): UrTicket[] {
	const byId = new Map(tickets.map((t) => [t.id, t]));
	const done = new Set<string>();
	const order: UrTicket[] = [];
	for (const start of tickets) {
		const chain: UrTicket[] = [];
		const onChain = new Set<string>();
		let current: UrTicket | undefined = start;
		while (current !== undefined && !done.has(current.id)) {
			if (onChain.has(current.id)) {
				throw lineError(current.line, `parent cycle through ${current.id}`);
			}
			onChain.add(current.id);
			chain.push(current);
			const parent = parentOf(current);
			current = parent === null ? undefined : byId.get(parent);
		}
		for (const t of chain.reverse()) {
			done.add(t.id);
			order.push(t);
		}
	}
	return order;
}
