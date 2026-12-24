/**
 * `ticket_claim`: which agent session holds a ticket (at most one, enforced by
 * the primary key). Works on internal ticket IDs: `TicketManager` resolves
 * refs and calls in here, so this manager does not depend on it.
 */
import { insertActivity } from "../activities.js";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { TicketStatus } from "../model.js";
import {
	externalIdSql,
	requireOpenTicket,
	ticketRefStatus,
} from "../tickets/rollups.js";
import type { MessageManager } from "./messages.js";
import type { Clock } from "./presence.js";
import type { AgentSession, AgentSessionManager } from "./sessions.js";
import type { ResolvedWorker, WorkerManager } from "./workers.js";

export interface ClaimOptions {
	/** Take the ticket even from a live holder. */
	force?: boolean | undefined;
	/** One of the session's workers (name or agent id; made if unknown) to work the ticket. */
	worker?: string | undefined;
	/** Clear the ticket's worker. */
	noWorker?: boolean | undefined;
}

/** A held ticket, as session listings show it. */
export interface HeldTicket {
	id: string;
	title: string;
	status: TicketStatus;
}

export class ClaimManager {
	constructor(
		private readonly db: Db,
		private readonly sessions: AgentSessionManager,
		private readonly messages: MessageManager,
		private readonly workers: WorkerManager,
		private readonly clock: Clock,
	) {}

	/** The session `sessionId` if it has not ended; not_found otherwise. */
	session(sessionId: number): AgentSession {
		return this.sessions.live(sessionId);
	}

	/**
	 * Gives the ticket to `sessionId`, optionally for one of its workers.
	 * Re-claiming is a no-op unless the worker changes (hand-off, assign or
	 * unassign, each noted); a closed ticket
	 * or a live holder is a `conflict` (the holder unless `force`); a stale
	 * holder is taken over, and told so by message.
	 */
	claim(ticketId: number, sessionId: number, options: ClaimOptions = {}): void {
		const session = this.sessions.live(sessionId);
		const ref = requireOpenTicket(this.db, ticketId);
		if (options.worker !== undefined && options.worker.trim() === "") {
			throw new UrukError("invalid_argument", "worker must not be empty");
		}
		if (options.worker !== undefined && options.noWorker) {
			throw new UrukError(
				"invalid_argument",
				"worker and noWorker are mutually exclusive",
			);
		}
		const holder = this.holder(ticketId);
		if (holder?.id === session.id) {
			this.reassign(ticketId, session, options);
			return;
		}
		if (holder && !holder.stale && !options.force) {
			throw new UrukError(
				"conflict",
				`${this.heldMessage(ticketId, holder)}; use --force to take it over`,
			);
		}
		const at = this.clock().toISOString();
		this.db.transaction(() => {
			const worker =
				options.worker !== undefined
					? this.worker(session.id, options.worker)
					: null;
			this.db
				.prepare(
					`INSERT INTO ticket_claim (ticket_id, session_id, claimed_at, worker_id) VALUES (?, ?, ?, ?)
					 ON CONFLICT (ticket_id) DO UPDATE SET session_id = excluded.session_id,
					   claimed_at = excluded.claimed_at, worker_id = excluded.worker_id`,
				)
				.run(ticketId, session.id, at, worker?.id ?? null);
			const message =
				(holder
					? `taken over from ${holder.name} by ${session.name}`
					: `claimed by ${session.name}`) +
				(worker ? ` for worker ${worker.name}` : "");
			this.note(ticketId, session.name, message);
			if (holder) {
				this.messages.send({
					from: session.id,
					toSession: holder.id,
					body: `your claim on ${ref} was taken by ${session.name}`,
				});
			}
		})();
	}

	/** The session re-claims its own ticket: only a worker change does anything. */
	private reassign(
		ticketId: number,
		session: AgentSession,
		options: ClaimOptions,
	): void {
		if (options.worker === undefined && !options.noWorker) return;
		this.db.transaction(() => {
			const current = this.db
				.prepare(
					`SELECT w.name FROM ticket_claim c LEFT JOIN agent_worker w ON w.id = c.worker_id
					 WHERE c.ticket_id = ?`,
				)
				.get(ticketId) as { name: string | null };
			const next =
				options.worker === undefined
					? null
					: this.worker(session.id, options.worker);
			if ((next?.name ?? null) === current.name) return;
			this.db
				.prepare("UPDATE ticket_claim SET worker_id = ? WHERE ticket_id = ?")
				.run(next?.id ?? null, ticketId);
			const message = next
				? current.name
					? `handed from ${current.name} to ${next.name} by ${session.name}`
					: `assigned to ${next.name} by ${session.name}`
				: `worker ${current.name} unassigned`;
			this.note(ticketId, session.name, message);
		})();
	}

	/** The session's worker for `ref` (made if unknown); an ended one is a `conflict`. */
	private worker(sessionId: number, ref: string): ResolvedWorker {
		const worker = this.workers.resolve(sessionId, ref, { create: true });
		if (worker.ended_at !== null) {
			throw new UrukError("conflict", `worker ${worker.name} has ended`);
		}
		return worker;
	}

	/**
	 * Releases the ticket held by `sessionId`: false (and no activity) when
	 * unheld, a `conflict` when another session holds it.
	 */
	release(ticketId: number, sessionId: number): boolean {
		const session = this.sessions.live(sessionId);
		const holder = this.holder(ticketId);
		if (!holder) return false;
		if (holder.id !== session.id) {
			throw new UrukError("conflict", this.heldMessage(ticketId, holder));
		}
		this.drop(ticketId, session.name, `released by ${session.name}`);
		return true;
	}

	/**
	 * Releases whoever holds the ticket because `by` (null: no session) closed,
	 * reopened or marked it to_verify (`on`).
	 */
	releaseOnStatus(
		ticketId: number,
		on: "close" | "reopen" | "to_verify",
		by: number | null,
	): void {
		const holder = this.holder(ticketId);
		if (!holder) return;
		if (by === null) {
			this.drop(
				ticketId,
				holder.name,
				`claim of ${holder.name} released on ${on}`,
			);
			return;
		}
		const name = this.sessions.live(by).name;
		const message =
			by === holder.id
				? `released by ${name}${on === "to_verify" ? " (to_verify)" : ""}`
				: `claim of ${holder.name} released on ${on} by ${name}`;
		this.drop(ticketId, name, message);
	}

	/** The session holding the ticket, or null. */
	holder(ticketId: number): AgentSession | null {
		const row = this.db
			.prepare("SELECT session_id FROM ticket_claim WHERE ticket_id = ?")
			.get(ticketId) as { session_id: number } | undefined;
		return row ? this.sessions.get(row.session_id) : null;
	}

	/** Tickets held by `sessionId` (every claimed ticket when omitted), by claim time. */
	held(sessionId?: number): HeldTicket[] {
		return this.db
			.prepare(
				`SELECT ${externalIdSql("t")} AS id, t.title, t.status
				 FROM ticket_claim c JOIN ticket t ON t.id = c.ticket_id
				 WHERE ? IS NULL OR c.session_id = ? ORDER BY c.claimed_at, t.id`,
			)
			.all(sessionId ?? null, sessionId ?? null) as HeldTicket[];
	}

	private drop(ticketId: number, author: string, message: string): void {
		this.db.transaction(() => {
			this.db
				.prepare("DELETE FROM ticket_claim WHERE ticket_id = ?")
				.run(ticketId);
			this.note(ticketId, author, message);
		})();
	}

	private note(ticketId: number, author: string, message: string): void {
		insertActivity(this.db, ticketId, {
			timestamp: this.clock().toISOString(),
			author,
			message,
			meta: {},
		});
	}

	private heldMessage(ticketId: number, holder: AgentSession): string {
		const { ref } = ticketRefStatus(this.db, ticketId);
		const minutes = Math.floor(
			(this.clock().getTime() - Date.parse(holder.last_seen_at)) / 60000,
		);
		return `${ref} is held by ${holder.name}, last seen ${minutes}m ago`;
	}
}
