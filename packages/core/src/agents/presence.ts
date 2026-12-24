/** What sessions and claims share: the clock, staleness and display names. */
import type { AgentHarness } from "../model.js";

/** The current time; injected so tests control it. */
export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/** A session is stale once this long passes without a heartbeat. */
export const STALE_AFTER_MS = 30 * 60 * 1000;

/** A worker is quiet once this long passes without a beat. */
export const QUIET_AFTER_MS = 10 * 60 * 1000;

/** A session is wakeable once this long passes without a prompt or tool call. */
export const WAKE_IDLE_MS = 5 * 60 * 1000;

/** A session is woken at most this often. */
export const WAKE_EVERY_MS = 10 * 60 * 1000;

/** Sessions ended, or unseen, for this long are deleted on the next register. */
export const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

/** `<harness>@<host>#<id>`, e.g. `claude@laptop#3`. */
export function sessionName(harness: string, host: string, id: number): string {
	return `${harness}@${host}#${id}`;
}

/** SQL for the `sessionName` of `agent_session` row `alias`. */
export function sessionNameSql(alias: string): string {
	return `${alias}.harness || '@' || ${alias}.host || '#' || ${alias}.id`;
}

/** True when `lastSeenAt` is more than `STALE_AFTER_MS` before `at`. */
export function isStale(lastSeenAt: string, at: Date): boolean {
	return at.getTime() - Date.parse(lastSeenAt) > STALE_AFTER_MS;
}

/** True when `lastSeenAt` is more than `QUIET_AFTER_MS` before `at`. */
export function isQuiet(lastSeenAt: string, at: Date): boolean {
	return at.getTime() - Date.parse(lastSeenAt) > QUIET_AFTER_MS;
}

/** ISO time `ms` before `at`. */
export function before(at: Date, ms: number): string {
	return new Date(at.getTime() - ms).toISOString();
}

/** The subagent working a claimed ticket. */
export interface ClaimWorker {
	name: string;
	agent_type: string | null;
	last_seen_at: string;
	quiet: boolean;
}

/** The session holding a ticket, as ticket output shows it. */
export interface TicketClaim {
	session: number;
	name: string;
	harness: AgentHarness;
	host: string;
	last_seen_at: string;
	stale: boolean;
	worker: ClaimWorker | null;
}

/**
 * SQL for the claim on `ticket t` as a JSON object (NULL when unclaimed);
 * `toClaim` turns it into a `TicketClaim`.
 */
export const CLAIM_JSON_SQL = `(SELECT json_object('session', s.id, 'harness', s.harness,
	'host', s.host, 'last_seen_at', s.last_seen_at,
	'worker', json((SELECT json_object('name', w.name, 'agent_type', w.agent_type,
	  'last_seen_at', w.last_seen_at) FROM agent_worker w WHERE w.id = c.worker_id)))
	FROM ticket_claim c JOIN agent_session s ON s.id = c.session_id
	WHERE c.ticket_id = t.id)`;

export function toClaim(json: string | null, at: Date): TicketClaim | null {
	if (json === null) return null;
	const row = JSON.parse(json) as Omit<
		TicketClaim,
		"name" | "stale" | "worker"
	> & { worker: Omit<ClaimWorker, "quiet"> | null };
	return {
		session: row.session,
		name: sessionName(row.harness, row.host, row.session),
		harness: row.harness,
		host: row.host,
		last_seen_at: row.last_seen_at,
		stale: isStale(row.last_seen_at, at),
		worker: row.worker
			? { ...row.worker, quiet: isQuiet(row.worker.last_seen_at, at) }
			: null,
	};
}
