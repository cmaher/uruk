/**
 * `ticket_claim`: which agent session holds a ticket (at most one, enforced by
 * the primary key). Works on internal ticket IDs: `TicketManager` resolves
 * refs and calls in here, so this manager does not depend on it.
 */
import { insertActivity } from "../activities.js";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { TicketStatus } from "../model.js";
import { CLOSED, externalIdSql } from "../tickets/rollups.js";
import type { MessageManager } from "./messages.js";
import type { Clock } from "./presence.js";
import type { AgentSession, AgentSessionManager } from "./sessions.js";

export interface ClaimOptions {
	/** Take the ticket even from a live holder. */
	force?: boolean | undefined;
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
		private readonly clock: Clock,
	) {}

	/** The session `sessionId` if it has not ended; not_found otherwise. */
	session(sessionId: number): AgentSession {
		return this.sessions.live(sessionId);
	}

	/**
	 * Gives the ticket to `sessionId`. Re-claiming is a no-op; a closed ticket
	 * or a live holder is a `conflict` (the holder unless `force`); a stale
	 * holder is taken over, and told so by message.
	 */
	claim(ticketId: number, sessionId: number, options: ClaimOptions = {}): void {
		const session = this.sessions.live(sessionId);
		const { ref, status } = this.ticketRow(ticketId);
		if (status === CLOSED) {
			throw new UrukError("conflict", `${ref} is closed`);
		}
		const holder = this.holder(ticketId);
		if (holder?.id === session.id) return;
		if (holder && !holder.stale && !options.force) {
			throw new UrukError(
				"conflict",
				`${this.heldMessage(ticketId, holder)}; use --force to take it over`,
			);
		}
		const at = this.clock().toISOString();
		this.db.transaction(() => {
			this.db
				.prepare(
					`INSERT INTO ticket_claim (ticket_id, session_id, claimed_at) VALUES (?, ?, ?)
					 ON CONFLICT (ticket_id) DO UPDATE SET session_id = excluded.session_id,
					   claimed_at = excluded.claimed_at`,
				)
				.run(ticketId, session.id, at);
			const message = holder
				? `taken over from ${holder.name} by ${session.name}`
				: `claimed by ${session.name}`;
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
	 * Releases whoever holds the ticket because `by` (null: no session) closed
	 * or reopened it (`on`).
	 */
	releaseOnStatus(
		ticketId: number,
		on: "close" | "reopen",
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
				? `released by ${name}`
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

	private ticketRow(ticketId: number): { ref: string; status: TicketStatus } {
		return this.db
			.prepare(
				`SELECT ${externalIdSql("t")} AS ref, t.status FROM ticket t WHERE t.id = ?`,
			)
			.get(ticketId) as { ref: string; status: TicketStatus };
	}

	private heldMessage(ticketId: number, holder: AgentSession): string {
		const { ref } = this.ticketRow(ticketId);
		const minutes = Math.floor(
			(this.clock().getTime() - Date.parse(holder.last_seen_at)) / 60000,
		);
		return `${ref} is held by ${holder.name}, last seen ${minutes}m ago`;
	}
}
