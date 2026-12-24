/**
 * Work queues: named, ordered lists of tickets across projects (`queue_item`).
 * A queue exists while it has items; closed tickets keep their item but are
 * hidden, and return in place when reopened.
 */
import type { MessageManager } from "./agents/messages.js";
import type { Clock } from "./agents/presence.js";
import type {
	AgentSession,
	AgentSessionManager,
	WakeTarget,
} from "./agents/sessions.js";
import { type StreamState, stateOf } from "./agents/streams.js";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import type { TicketStatus } from "./model.js";
import { appendRank, type RankScope, rankNextTo } from "./rank.js";
import type { TicketManager } from "./tickets/manager.js";
import { selectTree } from "./tickets/queries.js";
import { CLOSED, externalIdSql } from "./tickets/rollups.js";
import type { Ticket } from "./tickets/types.js";

export const DEFAULT_QUEUE = "main";

const RANK_SCOPE: RankScope = { table: "queue_item", parentColumn: "queue" };
/** `<harness>@<host>#<id>`: a session name used as a queue ref. */
const SESSION_REF = /^[^@#]+@.+#(\d+)$/;
const QUEUE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Where an added or moved ticket goes; `first` is before the first visible item. */
export type QueuePlace =
	| { first: true }
	| { before: string }
	| { after: string };

/** A queue item's ticket, in brief. */
export interface QueueEntryRef {
	id: string;
	title: string;
	status: TicketStatus;
}

/** How many of an item's leaves are in each state (a held open leaf counts as in_progress). */
export interface LeafCounts {
	ready: number;
	blocked: number;
	in_progress: number;
	in_review: number;
	stale: number;
	to_verify: number;
}

export interface QueueItem extends QueueEntryRef {
	/** 1-based among the returned items. */
	position: number;
	project: string;
	counts: LeafCounts;
}

export type SkippedItem = QueueEntryRef & { counts: LeafCounts };

/** What to work on now: the first item with ready work and its ready leaves. */
export interface QueueNext {
	queue: string;
	item: QueueEntryRef | null;
	ready: Ticket[];
	skipped: SkippedItem[];
}

export interface QueueName {
	name: string;
	/** Visible (not closed) items. */
	items: number;
}

interface ItemRow {
	id: number;
	ticket_id: number;
	ref: string;
	title: string;
	status: TicketStatus;
	project: string;
}

/** The queue name, once it is valid. */
export function requireQueueName(name: string): string {
	if (!QUEUE_NAME.test(name)) {
		throw new UrukError(
			"invalid_argument",
			`invalid queue: ${name} (a queue name: lowercase letters, digits and -, or a session name <harness>@<host>#<id>)`,
		);
	}
	return name;
}

export class QueueManager {
	constructor(
		private readonly db: Db,
		private readonly tickets: TicketManager,
		private readonly sessions: AgentSessionManager,
		private readonly messages: MessageManager,
		private readonly clock: Clock,
	) {}

	/**
	 * A queue name, or a session name (`claude@host#3`) for the queue that
	 * session is bound to (invalid_argument when unbound, not_found when the
	 * session is unknown or ended).
	 */
	resolveQueue(ref: string): string {
		const match = SESSION_REF.exec(ref);
		if (!match) return requireQueueName(ref);
		const id = Number(match[1]);
		const session = this.sessions
			.list({ includeStale: true })
			.find((s) => s.id === id && s.name === ref);
		if (!session) throw new UrukError("not_found", `session ${ref} not found`);
		if (session.queue === null) {
			throw new UrukError("invalid_argument", `session ${ref} has no queue`);
		}
		return session.queue;
	}

	/** Binds a live session to a queue, or unbinds it with null. */
	bind(sessionId: number, queue: string | null): AgentSession {
		const name = queue === null ? null : requireQueueName(queue);
		this.sessions.live(sessionId);
		this.db
			.prepare("UPDATE agent_session SET queue = ? WHERE id = ?")
			.run(name, sessionId);
		return this.sessions.get(sessionId);
	}

	/**
	 * Adds tickets in the given order, at the end or at `place` (several refs
	 * keep their order). Everything or nothing: an unknown, closed or already
	 * queued ticket aborts the call.
	 */
	add(
		queue: string,
		refs: string[],
		place?: QueuePlace,
		options: { by?: number | null; wakeHost?: string | undefined } = {},
	): { items: QueueItem[]; wake: WakeTarget[] } {
		queue = this.resolveQueue(queue);
		const by = options.by ?? null;
		if (refs.length === 0) {
			throw new UrukError("invalid_argument", "no tickets to add");
		}
		const sender = by === null ? null : this.sessions.live(by);
		const ids = refs.map((ref) => this.tickets.resolve(ref));
		this.db.transaction(() => {
			const anchor = place ? this.anchor(queue, place) : null;
			let previous: number | null = null;
			for (const [index, ticketId] of ids.entries()) {
				this.assertAddable(queue, refs[index] as string, ticketId);
				const itemId = this.insert(queue, ticketId);
				if (anchor !== null) {
					this.placeNextTo(
						itemId,
						previous === null ? anchor : { after: previous },
					);
				}
				previous = itemId;
			}
		})();
		const wake = this.notify(queue, ids, sender, options.wakeHost);
		const items = this.list(queue).filter((item) =>
			ids.includes(this.tickets.resolve(item.id)),
		);
		return { items, wake };
	}

	/** Removes tickets from the queue; one not in it is not_found. */
	remove(queue: string, refs: string[]): void {
		queue = this.resolveQueue(queue);
		this.db.transaction(() => {
			const items = refs.map((ref) => this.item(queue, ref));
			for (const id of items) {
				this.db.prepare("DELETE FROM queue_item WHERE id = ?").run(id);
			}
		})();
	}

	/** Moves a queued ticket; the anchor must be queued too. */
	move(queue: string, ref: string, place: QueuePlace): QueueItem[] {
		queue = this.resolveQueue(queue);
		this.db.transaction(() => {
			const id = this.item(queue, ref);
			const anchor = this.anchor(queue, place);
			if (anchor === null) return;
			const target = "before" in anchor ? anchor.before : anchor.after;
			if (target === id) {
				// `first` on the first visible item is a no-op; naming it as its own anchor is an error.
				if ("first" in place) return;
				throw new UrukError(
					"invalid_argument",
					"cannot move an item next to itself",
				);
			}
			this.placeNextTo(id, anchor);
		})();
		return this.list(queue);
	}

	/** Items in rank order; closed tickets only with `all`. */
	list(queue: string, options: { all?: boolean } = {}): QueueItem[] {
		queue = this.resolveQueue(queue);
		return this.rows(queue, options.all ?? false).map((row, index) => ({
			position: index + 1,
			id: row.ref,
			title: row.title,
			status: row.status,
			project: row.project,
			counts: countLeaves(this.leaves(row)),
		}));
	}

	/**
	 * The first visible item with an unclaimed ready leaf, with all its ready
	 * leaves in `ReadyManager` order; earlier items are skipped with leaf
	 * counts. Read-only: nothing is claimed.
	 */
	next(queue: string): QueueNext {
		queue = this.resolveQueue(queue);
		const skipped: SkippedItem[] = [];
		for (const row of this.rows(queue, false)) {
			const leaves = this.leaves(row);
			const ready = leaves.filter((t) => leafState(t) === "ready");
			const entry = { id: row.ref, title: row.title, status: row.status };
			if (ready.length > 0) {
				// Stable sort: tree order survives within a priority.
				ready.sort((a, b) => a.priority - b.priority);
				return { queue, item: entry, ready, skipped };
			}
			skipped.push({ ...entry, counts: countLeaves(leaves) });
		}
		return { queue, item: null, ready: [], skipped };
	}

	/**
	 * Non-closed tickets in the item's subtree with no children at all,
	 * depth-first (a childless item is its own leaf; one whose children are all
	 * closed has none).
	 */
	private leaves(row: ItemRow): Ticket[] {
		return selectTree(this.db, row.ticket_id, [], this.clock())
			.filter((t) => t.status !== CLOSED && t.children_total === 0)
			.map(({ depth: _, ...ticket }) => ticket);
	}

	/** Queues with at least one item, by name. */
	names(): QueueName[] {
		return this.db
			.prepare(
				`SELECT q.queue AS name, coalesce(sum(t.status != ?), 0) AS items
				 FROM queue_item q JOIN ticket t ON t.id = q.ticket_id
				 GROUP BY q.queue ORDER BY q.queue`,
			)
			.all(CLOSED) as QueueName[];
	}

	/** Mails every live session bound to `queue` except the sender; returns those to wake. */
	private notify(
		queue: string,
		ticketIds: number[],
		sender: AgentSession | null,
		wakeHost: string | undefined,
	): WakeTarget[] {
		const bound = this.db
			.prepare(
				"SELECT id FROM agent_session WHERE queue = ? AND ended_at IS NULL AND id IS NOT ? ORDER BY id",
			)
			.all(queue, sender?.id ?? null) as { id: number }[];
		const refs = ticketIds.map(
			(id) =>
				(
					this.db
						.prepare(
							`SELECT ${externalIdSql("t")} AS ref FROM ticket t WHERE t.id = ?`,
						)
						.get(id) as { ref: string }
				).ref,
		);
		const added = refs.join(", ");
		const what =
			Buffer.byteLength(added) > 1000 ? `${refs.length} tickets` : added;
		const body = `${what} added to your queue ${queue} by ${sender?.name ?? "human"}`;
		return bound.flatMap(
			({ id }) =>
				this.messages.sendWaking(
					{ from: sender?.id, toSession: id, body },
					wakeHost,
				).wake,
		);
	}

	private rows(queue: string, all: boolean): ItemRow[] {
		return this.db
			.prepare(
				`SELECT q.id, q.ticket_id, ${externalIdSql("t")} AS ref, t.title, t.status,
				 (SELECT key FROM project WHERE id = t.project_id) AS project
				 FROM queue_item q JOIN ticket t ON t.id = q.ticket_id
				 WHERE q.queue = ? AND (? OR t.status != ?) ORDER BY q.rank, q.id`,
			)
			.all(queue, all ? 1 : 0, CLOSED) as ItemRow[];
	}

	/** The item id (internal) of a queued ticket; not_found when it is not queued. */
	private item(queue: string, ref: string): number {
		const row = this.db
			.prepare("SELECT id FROM queue_item WHERE queue = ? AND ticket_id = ?")
			.get(queue, this.tickets.resolve(ref)) as { id: number } | undefined;
		if (!row) {
			throw new UrukError("not_found", `${ref} is not in queue ${queue}`);
		}
		return row.id;
	}

	/** The item `place` names, as a rank target; null for `first` with nothing visible. */
	private anchor(
		queue: string,
		place: QueuePlace,
	): { before: number } | { after: number } | null {
		if ("first" in place) {
			const first = this.rows(queue, false)[0];
			return first ? { before: first.id } : null;
		}
		if ("before" in place) return { before: this.item(queue, place.before) };
		return { after: this.item(queue, place.after) };
	}

	private placeNextTo(
		itemId: number,
		target: { before: number } | { after: number },
	): void {
		const text =
			"before" in target
				? { before: String(target.before) }
				: { after: String(target.after) };
		rankNextTo(this.db, RANK_SCOPE, itemId, text, Number);
	}

	private assertAddable(queue: string, ref: string, ticketId: number): void {
		const row = this.db
			.prepare("SELECT status FROM ticket WHERE id = ?")
			.get(ticketId) as { status: TicketStatus };
		if (row.status === CLOSED) {
			throw new UrukError("invalid_argument", `${ref} is closed`);
		}
		const at = this.rows(queue, false).findIndex(
			(r) => r.ticket_id === ticketId,
		);
		if (at >= 0) {
			throw new UrukError(
				"conflict",
				`${ref} is already in queue ${queue} at position ${at + 1}; use move`,
			);
		}
	}

	private insert(queue: string, ticketId: number): number {
		const at = this.clock().toISOString();
		return Number(
			this.db
				.prepare(
					`INSERT INTO queue_item (queue, ticket_id, rank, added_at, updated_at)
					 VALUES (?, ?, ?, ?, ?)`,
				)
				.run(queue, ticketId, appendRank(this.db, RANK_SCOPE, queue), at, at)
				.lastInsertRowid,
		);
	}
}

/** `stateOf`, except that an open leaf some session holds is in_progress. */
function leafState(ticket: Ticket): StreamState {
	const state = stateOf(ticket);
	return state === "ready" && ticket.claim ? "in_progress" : state;
}

function countLeaves(leaves: Ticket[]): LeafCounts {
	const counts: LeafCounts = {
		ready: 0,
		blocked: 0,
		in_progress: 0,
		in_review: 0,
		stale: 0,
		to_verify: 0,
	};
	for (const leaf of leaves) {
		const state = leafState(leaf);
		if (state !== "done") counts[state] += 1;
	}
	return counts;
}
