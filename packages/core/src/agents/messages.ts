/**
 * `agent_message`: mail between agent sessions. A message goes to one session
 * or to a ticket; ticket mail is delivered to whichever session holds the
 * ticket when mail is taken (unheld, it waits). Works on internal ticket IDs:
 * callers resolve refs through `TicketManager.resolve`.
 */
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { externalIdSql, requireOpenTicket } from "../tickets/rollups.js";
import { before, type Clock, sessionNameSql } from "./presence.js";
import type { AgentSessionManager, WakeTarget } from "./sessions.js";

/** Read messages are deleted once read this long ago (on the next send). */
export const MESSAGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The longest body `send` accepts, in UTF-8 bytes: one message always fits a default `take`. */
export const MAX_BODY_BYTES = 2048;

export interface SendMessage {
	/** The sending session; omitted when no session sends. */
	from?: number | undefined;
	/** Exactly one of `toSession` and `toTicket` (an internal ticket ID). */
	toSession?: number | undefined;
	toTicket?: number | undefined;
	body: string;
}

export interface AgentMessage {
	id: number;
	/** Sender's session name; null when no session sent it or it was pruned. */
	from: string | null;
	to_session: string | null;
	/** Ticket ref (`gs-1`) for ticket mail. */
	to_ticket: string | null;
	body: string;
	created_at: string;
	read_at: string | null;
	read_by: string | null;
}

export interface TakeOptions {
	/** At most this many messages (default 3; below 1 counts as 1). */
	maxCount?: number | undefined;
	/** At most this many body bytes, though the first message is always taken (default 2048). */
	maxBytes?: number | undefined;
}

export interface Taken {
	messages: AgentMessage[];
	/** Messages still pending after this take. */
	more: number;
}

/** SQL for the session name (`sessionName`) of session `alias`, or NULL. */
const name = (alias: string) =>
	`(SELECT ${sessionNameSql("s")} FROM agent_session s WHERE s.id = ${alias})`;

const SELECT_MESSAGE = `SELECT m.id, ${name("m.from_session_id")} AS "from",
	${name("m.to_session_id")} AS to_session,
	(SELECT ${externalIdSql("t")} FROM ticket t WHERE t.id = m.to_ticket_id) AS to_ticket,
	m.body, m.created_at, m.read_at, ${name("m.read_by_session_id")} AS read_by
	FROM agent_message m`;

/** Unread mail for session `@session`: to it, or to a ticket it holds now. */
const PENDING_WHERE = `m.read_at IS NULL AND (m.to_session_id = @session OR m.to_ticket_id IN
	(SELECT c.ticket_id FROM ticket_claim c WHERE c.session_id = @session))`;

export class MessageManager {
	constructor(
		private readonly db: Db,
		private readonly sessions: AgentSessionManager,
		private readonly clock: Clock,
	) {}

	/**
	 * Sends a message; the recipient session may be stale but not ended.
	 * Prunes read messages past `MESSAGE_RETENTION_MS` first.
	 */
	send(input: SendMessage): AgentMessage {
		if (input.body.trim() === "") {
			throw new UrukError("invalid_argument", "message body must not be empty");
		}
		if (Buffer.byteLength(input.body) > MAX_BODY_BYTES) {
			throw new UrukError(
				"invalid_argument",
				`message body must be at most ${MAX_BODY_BYTES} bytes`,
			);
		}
		if ((input.toSession === undefined) === (input.toTicket === undefined)) {
			throw new UrukError(
				"invalid_argument",
				"a message goes to exactly one of a session or a ticket",
			);
		}
		const from =
			input.from === undefined ? null : this.sessions.live(input.from).id;
		const toSession =
			input.toSession === undefined
				? null
				: this.sessions.live(input.toSession).id;
		const toTicket = input.toTicket ?? null;
		if (toTicket !== null) requireOpenTicket(this.db, toTicket);
		const at = this.clock();
		const id = this.db.transaction(() => {
			this.db
				.prepare(
					"DELETE FROM agent_message WHERE read_at IS NOT NULL AND read_at < ?",
				)
				.run(before(at, MESSAGE_RETENTION_MS));
			return Number(
				this.db
					.prepare(
						`INSERT INTO agent_message (from_session_id, to_session_id, to_ticket_id, body,
						   created_at) VALUES (?, ?, ?, ?, ?)`,
					)
					.run(from, toSession, toTicket, input.body, at.toISOString())
					.lastInsertRowid,
			);
		})();
		return this.get(id);
	}

	/**
	 * `send`, plus the recipient (for ticket mail, its current holder) when it
	 * is wakeable now on `wakeHost`, marked woken in the same transaction. No
	 * `wakeHost`: nobody is woken or marked.
	 */
	sendWaking(
		input: SendMessage,
		wakeHost?: string | undefined,
	): {
		message: AgentMessage;
		wake: WakeTarget[];
	} {
		return this.db.transaction(() => {
			const message = this.send(input);
			if (wakeHost === undefined) return { message, wake: [] };
			const recipients =
				input.toSession !== undefined
					? [input.toSession]
					: (
							this.db
								.prepare(
									"SELECT session_id FROM ticket_claim WHERE ticket_id = ?",
								)
								.all(input.toTicket) as { session_id: number }[]
						).map((row) => row.session_id);
			return {
				message,
				wake: this.sessions.takeWakeable(recipients, wakeHost),
			};
		})();
	}

	/** Unread mail for the session, oldest first, without marking it read. */
	pending(sessionId: number): AgentMessage[] {
		this.sessions.get(sessionId);
		return this.db
			.prepare(`${SELECT_MESSAGE} WHERE ${PENDING_WHERE} ORDER BY m.id`)
			.all({ session: sessionId }) as AgentMessage[];
	}

	/**
	 * Takes the oldest pending messages within the caps and marks them read by
	 * the session; `more` counts what is left.
	 */
	take(sessionId: number, options: TakeOptions = {}): Taken {
		this.sessions.live(sessionId);
		// At least one (non-integers floored), so a take always makes progress.
		const maxCount = Math.max(1, Math.floor(options.maxCount ?? 3) || 1);
		const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
		return this.db.transaction(() => {
			const pending = this.pending(sessionId);
			const taken: AgentMessage[] = [];
			let bytes = 0;
			for (const message of pending) {
				const size = Buffer.byteLength(message.body);
				if (taken.length >= maxCount) break;
				if (taken.length > 0 && bytes + size > maxBytes) break;
				taken.push(message);
				bytes += size;
			}
			const at = this.clock().toISOString();
			const mark = this.db.prepare(
				"UPDATE agent_message SET read_at = ?, read_by_session_id = ? WHERE id = ?",
			);
			for (const message of taken) mark.run(at, sessionId, message.id);
			return {
				messages: taken.map((message) => this.get(message.id)),
				more: pending.length - taken.length,
			};
		})();
	}

	/**
	 * The session's mail, oldest first: pending only, or with `all` also what
	 * it was sent or read before.
	 */
	inbox(
		sessionId: number,
		options: { all?: boolean | undefined } = {},
	): AgentMessage[] {
		if (!options.all) return this.pending(sessionId);
		this.sessions.get(sessionId);
		return this.db
			.prepare(
				`${SELECT_MESSAGE} WHERE m.to_session_id = @session OR m.read_by_session_id = @session
				 OR (${PENDING_WHERE}) ORDER BY m.id`,
			)
			.all({ session: sessionId }) as AgentMessage[];
	}

	private get(id: number): AgentMessage {
		return this.db
			.prepare(`${SELECT_MESSAGE} WHERE m.id = ?`)
			.get(id) as AgentMessage;
	}
}
