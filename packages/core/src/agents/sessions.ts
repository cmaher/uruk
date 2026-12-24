/**
 * `agent_session`: one row per harness session, registered and kept alive by
 * hooks. Stale after `STALE_AFTER_MS` without a heartbeat (its claims can then
 * be taken); ended or unseen sessions are pruned on register.
 */
import { insertActivity } from "../activities.js";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { type AgentHarness, parseHarness } from "../model.js";
import type { ProjectManager } from "../projects.js";
import type { RepoManager } from "../repos.js";
import {
	before,
	type Clock,
	isStale,
	PRUNE_AFTER_MS,
	STALE_AFTER_MS,
	sessionName,
	WAKE_EVERY_MS,
	WAKE_IDLE_MS,
} from "./presence.js";
import { type AgentWorker, SELECT_WORKER, toWorker } from "./workers.js";

/** The longest host name `register` accepts. */
export const MAX_HOST_LENGTH = 253;

export interface AgentSession {
	id: number;
	/** `<harness>@<host>#<id>` */
	name: string;
	harness: AgentHarness;
	harness_session_id: string;
	host: string;
	pid: number;
	cwd: string;
	/** Project key and repo name of the registered repo, if any. */
	project: string | null;
	repo: string | null;
	branch: string | null;
	/** The queue the session is bound to (`QueueManager.bind`), if any. */
	queue: string | null;
	/** The Rex pane the session runs in (`REX_BLOCK`, `REX_SERVER`), if any. */
	rex_block: string | null;
	rex_server: string | null;
	started_at: string;
	last_seen_at: string;
	ended_at: string | null;
	stale: boolean;
	/** Its live (not ended) workers, oldest first. */
	workers: AgentWorker[];
}

/** A session to wake: where its Rex pane is. */
export interface WakeTarget {
	session: number;
	name: string;
	host: string;
	/** The harness process: a wake is skipped when it is gone. */
	pid: number;
	rex_block: string;
	rex_server: string | null;
}

export interface RegisterSession {
	harness: string;
	harnessSessionId: string;
	host: string;
	pid: number;
	cwd: string;
	repo?: { project: string; name: string } | undefined;
	branch?: string | null | undefined;
	rexBlock?: string | null | undefined;
	rexServer?: string | null | undefined;
}

export interface ListSessions {
	/** Include stale sessions; ended sessions are never listed. */
	includeStale?: boolean | undefined;
	/** Only sessions on this host. */
	host?: string | undefined;
}

type SessionRow = Omit<AgentSession, "name" | "stale" | "workers"> & {
	woken_at: string | null;
	turn_ended_at: string | null;
};

const SELECT_SESSION = `SELECT s.id, s.harness, s.harness_session_id, s.host, s.pid, s.cwd,
	(SELECT p.key FROM repo r JOIN project p ON p.id = r.project_id WHERE r.id = s.repo_id) AS project,
	(SELECT r.name FROM repo r WHERE r.id = s.repo_id) AS repo,
	s.branch, s.queue, s.rex_block, s.rex_server, s.woken_at, s.turn_ended_at, s.started_at, s.last_seen_at, s.ended_at
	FROM agent_session s`;

export class AgentSessionManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
		private readonly repos: RepoManager,
		private readonly clock: Clock,
	) {}

	/**
	 * Registers a session, or refreshes (and un-ends) the one with the same
	 * harness, harness session id and host. Prunes old sessions first.
	 */
	register(input: RegisterSession): AgentSession {
		const harness = parseHarness(input.harness);
		const required: [string, string][] = [
			["harness session id", input.harnessSessionId],
			["host", input.host],
			["cwd", input.cwd],
		];
		for (const [field, value] of required) {
			if (value.trim() === "") {
				throw new UrukError("invalid_argument", `${field} must not be empty`);
			}
		}
		// A DNS name's limit; also keeps session names (and so takeover notices) short.
		if (input.host.length > MAX_HOST_LENGTH) {
			throw new UrukError(
				"invalid_argument",
				`host must be at most ${MAX_HOST_LENGTH} characters`,
			);
		}
		if (!Number.isInteger(input.pid) || input.pid <= 0) {
			throw new UrukError(
				"invalid_argument",
				`pid must be a positive integer: ${input.pid}`,
			);
		}
		const repoId = input.repo ? this.repoId(input.repo) : null;
		const at = this.clock().toISOString();
		const id = this.db.transaction(() => {
			this.prune();
			const row = this.db
				.prepare(
					`INSERT INTO agent_session (harness, harness_session_id, host, pid, cwd, repo_id, branch,
					   rex_block, rex_server, started_at, last_seen_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					 ON CONFLICT (harness, harness_session_id, host) DO UPDATE SET
					   pid = excluded.pid, cwd = excluded.cwd, repo_id = excluded.repo_id,
					   branch = excluded.branch, rex_block = excluded.rex_block,
					   rex_server = excluded.rex_server, last_seen_at = excluded.last_seen_at, ended_at = NULL,
					   turn_ended_at = NULL
					 RETURNING id`,
				)
				.get(
					harness,
					input.harnessSessionId,
					input.host,
					input.pid,
					input.cwd,
					repoId,
					input.branch ?? null,
					input.rexBlock ?? null,
					input.rexServer ?? null,
					at,
					at,
				) as { id: number };
			// A pane holds one live session: older ones recorded it before a restart or reuse.
			if (input.rexBlock) {
				this.db
					.prepare(
						"UPDATE agent_session SET rex_block = NULL, rex_server = NULL WHERE host = ? AND rex_block = ? AND id != ?",
					)
					.run(input.host, input.rexBlock, row.id);
			}
			return row.id;
		})();
		return this.get(id);
	}

	/** Marks the session seen now; `revived` when it had gone stale. */
	heartbeat(id: number): { revived: boolean } {
		const session = this.live(id);
		// A prompt or tool call: a new turn is under way.
		this.db
			.prepare(
				"UPDATE agent_session SET last_seen_at = ?, turn_ended_at = NULL WHERE id = ?",
			)
			.run(this.clock().toISOString(), id);
		return { revived: session.stale };
	}

	/** The session finished a turn: it sits at an empty prompt until its next beat. */
	turnEnd(id: number): AgentSession {
		this.live(id);
		this.db
			.prepare("UPDATE agent_session SET turn_ended_at = ? WHERE id = ?")
			.run(this.clock().toISOString(), id);
		return this.get(id);
	}

	/** Ends the session and releases its claims. */
	end(id: number): AgentSession {
		const session = this.live(id);
		this.db.transaction(() => {
			this.releaseAll(session, "session ended");
			// Ended, not deleted: a revived session keeps counting from w<n+1>.
			this.db
				.prepare(
					"UPDATE agent_worker SET ended_at = ? WHERE session_id = ? AND ended_at IS NULL",
				)
				.run(this.clock().toISOString(), id);
			this.db
				.prepare("UPDATE agent_session SET ended_at = ? WHERE id = ?")
				.run(this.clock().toISOString(), id);
		})();
		return this.get(id);
	}

	/** Sessions not ended, oldest first; stale ones only with `includeStale`. */
	list(options: ListSessions = {}): AgentSession[] {
		const rows = this.db
			.prepare(
				`${SELECT_SESSION} WHERE s.ended_at IS NULL AND (? OR s.last_seen_at >= ?)
				 AND (? IS NULL OR s.host = ?) ORDER BY s.id`,
			)
			.all(
				options.includeStale ? 1 : 0,
				before(this.clock(), STALE_AFTER_MS),
				options.host ?? null,
				options.host ?? null,
			) as SessionRow[];
		return rows.map((row) => this.toSession(row));
	}

	get(id: number): AgentSession {
		const row = this.db.prepare(`${SELECT_SESSION} WHERE s.id = ?`).get(id) as
			| SessionRow
			| undefined;
		if (!row) throw new UrukError("not_found", `session ${id} not found`);
		return this.toSession(row);
	}

	/** A session that has not ended; not_found otherwise. */
	live(id: number): AgentSession {
		const session = this.get(id);
		if (session.ended_at !== null) {
			throw new UrukError("not_found", `session ${session.name} has ended`);
		}
		return session;
	}

	/**
	 * The wakeable ones among `ids` on `host`, marked woken now: live, in a Rex
	 * pane, their turn ended `WAKE_IDLE_MS` ago (a session mid-turn or waiting
	 * on a dialog never had a turn end) and not woken within `WAKE_EVERY_MS`.
	 * Marking is what keeps two senders from both waking one.
	 */
	takeWakeable(ids: number[], host: string): WakeTarget[] {
		const now = this.clock();
		const endedBefore = before(now, WAKE_IDLE_MS);
		const wokenBefore = before(now, WAKE_EVERY_MS);
		const mark = this.db.prepare(
			"UPDATE agent_session SET woken_at = ? WHERE id = ?",
		);
		return this.db.transaction(() => {
			const targets: WakeTarget[] = [];
			for (const id of new Set(ids)) {
				const row = this.db
					.prepare(`${SELECT_SESSION} WHERE s.id = ?`)
					.get(id) as SessionRow | undefined;
				if (!row || row.ended_at !== null || row.rex_block === null) continue;
				if (row.host !== host) continue;
				if (row.turn_ended_at === null || row.turn_ended_at > endedBefore)
					continue;
				if (row.woken_at !== null && row.woken_at > wokenBefore) continue;
				mark.run(now.toISOString(), id);
				targets.push({
					session: id,
					name: sessionName(row.harness, row.host, id),
					host: row.host,
					pid: row.pid,
					rex_block: row.rex_block,
					rex_server: row.rex_server,
				});
			}
			return targets;
		})();
	}

	/** Deletes sessions ended, or unseen, for `PRUNE_AFTER_MS`, releasing their claims. */
	private prune(): void {
		const cutoff = before(this.clock(), PRUNE_AFTER_MS);
		const rows = this.db
			.prepare(
				`${SELECT_SESSION} WHERE s.ended_at < ? OR s.last_seen_at < ? ORDER BY s.id`,
			)
			.all(cutoff, cutoff) as SessionRow[];
		const remove = this.db.prepare("DELETE FROM agent_session WHERE id = ?");
		for (const row of rows) {
			this.releaseAll(this.toSession(row), "session pruned");
			remove.run(row.id);
		}
	}

	/** Releases every claim `session` holds, noting `reason` on each ticket. */
	private releaseAll(session: AgentSession, reason: string): void {
		const claims = this.db
			.prepare("SELECT ticket_id FROM ticket_claim WHERE session_id = ?")
			.all(session.id) as { ticket_id: number }[];
		const timestamp = this.clock().toISOString();
		for (const { ticket_id } of claims) {
			insertActivity(this.db, ticket_id, {
				timestamp,
				author: session.name,
				message: `released by ${session.name} (${reason})`,
				meta: {},
			});
		}
		this.db
			.prepare("DELETE FROM ticket_claim WHERE session_id = ?")
			.run(session.id);
	}

	private repoId(repo: { project: string; name: string }): number {
		const found = this.repos.find(
			this.projects.row(repo.project).id,
			repo.name,
		);
		if (!found) {
			throw new UrukError(
				"invalid_argument",
				`repo ${repo.name} does not belong to project ${repo.project}`,
			);
		}
		return found.id;
	}

	private liveWorkers(sessionId: number): AgentWorker[] {
		const rows = this.db
			.prepare(
				`${SELECT_WORKER} WHERE session_id = ? AND ended_at IS NULL ORDER BY id`,
			)
			.all(sessionId) as Parameters<typeof toWorker>[0][];
		return rows.map((row) => toWorker(row, this.clock()));
	}

	private toSession(row: SessionRow): AgentSession {
		const { woken_at: _woken, turn_ended_at: _ended, ...rest } = row;
		return {
			...rest,
			name: sessionName(row.harness, row.host, row.id),
			stale: isStale(row.last_seen_at, this.clock()),
			workers: this.liveWorkers(row.id),
		};
	}
}
