/**
 * `agent_worker`: the subagents of a session (Claude Code subagents, or helpers
 * a human or another harness names by hand). A claim may name one of its
 * session's workers. Refs resolve within the calling session only.
 */
import { insertActivity } from "../activities.js";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { type Clock, isQuiet, sessionNameSql } from "./presence.js";
import type { AgentSessionManager } from "./sessions.js";

/** Hand-made worker names. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** Names the `worker:` query term gives a meaning of its own. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(["none", "quiet"]);
/**
 * The shape of a Claude Code subagent id: `a` + 16 hex digits (e.g.
 * `a1dd99861de6639b0`), checked against Claude Code hook input on 2026-12-24.
 * Such a ref is always an agent id, never a name.
 */
const AGENT_ID_PATTERN = /^a[0-9a-f]{16}$/;

export interface AgentWorker {
	name: string;
	agent_type: string | null;
	harness_agent_id: string | null;
	started_at: string;
	last_seen_at: string;
	ended_at: string | null;
	/** Live and unseen for `QUIET_AFTER_MS`. */
	quiet: boolean;
}

/** A worker with the session it belongs to. */
export interface ListedWorker extends AgentWorker {
	session: number;
	session_name: string;
}

/** A worker row with its internal id: never serialize. */
export interface ResolvedWorker extends AgentWorker {
	id: number;
	session_id: number;
}

export interface StartWorker {
	/** Default: `w<n>`. */
	name?: string | undefined;
	harnessAgentId?: string | undefined;
	agentType?: string | undefined;
}

export interface ListWorkers {
	sessionId?: number | undefined;
	/** Only quiet workers. */
	quiet?: boolean | undefined;
	/** Include ended workers. */
	all?: boolean | undefined;
}

type WorkerRow = Omit<ResolvedWorker, "quiet">;

export const SELECT_WORKER = `SELECT id, session_id, name, agent_type, harness_agent_id,
	started_at, last_seen_at, ended_at FROM agent_worker`;

/** `AgentWorker` for `row` at `at`. */
export function toWorker(
	row: Omit<AgentWorker, "quiet">,
	at: Date,
): AgentWorker {
	return {
		name: row.name,
		agent_type: row.agent_type,
		harness_agent_id: row.harness_agent_id,
		started_at: row.started_at,
		last_seen_at: row.last_seen_at,
		ended_at: row.ended_at,
		quiet: row.ended_at === null && isQuiet(row.last_seen_at, at),
	};
}

export class WorkerManager {
	constructor(
		private readonly db: Db,
		private readonly sessions: AgentSessionManager,
		private readonly clock: Clock,
	) {}

	/**
	 * Starts a worker in the session. A worker with the same agent id (made
	 * earlier, e.g. by `--worker <agentId>`) is attached to, refreshed and
	 * un-ended; so is a same-named one without an agent id.
	 */
	start(sessionId: number, input: StartWorker = {}): ResolvedWorker {
		this.sessions.live(sessionId);
		const at = this.clock().toISOString();
		return this.db.transaction(() => {
			const byAgent = input.harnessAgentId
				? this.find(sessionId, "harness_agent_id", input.harnessAgentId)
				: null;
			const byName = input.name
				? this.find(sessionId, "name", input.name)
				: null;
			if (input.name !== undefined) this.checkName(input.name);
			const existing = byAgent ?? byName;
			if (existing) {
				this.checkAttach(existing, byName, input);
				this.db
					.prepare(
						`UPDATE agent_worker SET last_seen_at = ?, ended_at = NULL,
						   harness_agent_id = COALESCE(?, harness_agent_id),
						   agent_type = COALESCE(?, agent_type) WHERE id = ?`,
					)
					.run(
						at,
						input.harnessAgentId ?? null,
						input.agentType ?? null,
						existing.id,
					);
				return this.byId(existing.id);
			}
			return this.insert(
				sessionId,
				input.name ?? this.nextName(sessionId),
				input.harnessAgentId ?? null,
				input.agentType ?? null,
				at,
			);
		})();
	}

	/**
	 * The worker `ref` names in the session: by name, then by agent id. An
	 * unknown ref is `not_found`, or with `create` made on the spot: a hand-made
	 * name, or (for an agent-id-looking or invalid name) a `w<n>` for that agent id.
	 */
	resolve(
		sessionId: number,
		ref: string,
		options: { create: boolean },
	): ResolvedWorker {
		this.sessions.live(sessionId);
		const found =
			this.find(sessionId, "name", ref) ??
			this.find(sessionId, "harness_agent_id", ref);
		if (found) return found;
		if (!options.create) {
			throw new UrukError("not_found", `worker ${ref} not found`);
		}
		const at = this.clock().toISOString();
		if (AGENT_ID_PATTERN.test(ref)) {
			return this.insert(sessionId, this.nextName(sessionId), ref, null, at);
		}
		this.checkName(ref);
		return this.insert(sessionId, ref, null, null, at);
	}

	/**
	 * Marks the worker seen, and its session (a busy subagent proves the
	 * session alive). Never takes mail. A beat on an ended worker is a no-op:
	 * a late beat must not revive it; only `start` does.
	 */
	beat(sessionId: number, ref: string): ResolvedWorker {
		const worker = this.resolve(sessionId, ref, { create: true });
		if (worker.ended_at !== null) return worker;
		const at = this.clock().toISOString();
		this.db.transaction(() => {
			this.db
				.prepare("UPDATE agent_worker SET last_seen_at = ? WHERE id = ?")
				.run(at, worker.id);
			this.sessions.heartbeat(sessionId);
		})();
		return this.byId(worker.id);
	}

	/** Ends the worker (idempotent); its claims stay with the session, without a worker. */
	end(sessionId: number, ref: string): ResolvedWorker {
		const worker = this.resolve(sessionId, ref, { create: false });
		if (worker.ended_at !== null) return worker;
		const at = this.clock().toISOString();
		const author = this.sessions.live(sessionId).name;
		this.db.transaction(() => {
			this.db
				.prepare("UPDATE agent_worker SET ended_at = ? WHERE id = ?")
				.run(at, worker.id);
			const claims = this.db
				.prepare("SELECT ticket_id FROM ticket_claim WHERE worker_id = ?")
				.all(worker.id) as { ticket_id: number }[];
			this.db
				.prepare("UPDATE ticket_claim SET worker_id = NULL WHERE worker_id = ?")
				.run(worker.id);
			for (const { ticket_id } of claims) {
				insertActivity(this.db, ticket_id, {
					timestamp: at,
					author,
					message: `worker ${worker.name} stopped`,
					meta: {},
				});
			}
		})();
		return this.byId(worker.id);
	}

	/** Live workers of live sessions (ended ones too with `all`), oldest first. */
	list(options: ListWorkers = {}): ListedWorker[] {
		const at = this.clock();
		const rows = this.db
			.prepare(
				`SELECT w.id, w.session_id, w.name, w.agent_type, w.harness_agent_id, w.started_at,
				   w.last_seen_at, w.ended_at, ${sessionNameSql("s")} AS session_name
				 FROM agent_worker w JOIN agent_session s ON s.id = w.session_id
				 WHERE s.ended_at IS NULL AND (? IS NULL OR w.session_id = ?)
				   AND (? OR w.ended_at IS NULL) ORDER BY w.id`,
			)
			.all(
				options.sessionId ?? null,
				options.sessionId ?? null,
				options.all ? 1 : 0,
			) as (WorkerRow & { session_name: string })[];
		return rows
			.map((row) => ({
				...toWorker(row, at),
				session: row.session_id,
				session_name: row.session_name,
			}))
			.filter((w) => !options.quiet || w.quiet);
	}

	private checkName(name: string): void {
		if (
			!NAME_PATTERN.test(name) ||
			RESERVED_NAMES.has(name) ||
			AGENT_ID_PATTERN.test(name)
		) {
			throw new UrukError(
				"invalid_argument",
				`invalid worker name: ${name} (lowercase letters, digits and -, up to 32)`,
			);
		}
	}

	/** Starting `input` onto `existing` must not clash with another worker or agent id. */
	private checkAttach(
		existing: ResolvedWorker,
		byName: ResolvedWorker | null,
		input: StartWorker,
	): void {
		if (byName && byName.id !== existing.id) {
			throw new UrukError(
				"conflict",
				`worker name ${byName.name} belongs to another worker`,
			);
		}
		const agent = input.harnessAgentId;
		if (
			agent &&
			existing.harness_agent_id &&
			existing.harness_agent_id !== agent
		) {
			throw new UrukError(
				"conflict",
				`worker ${existing.name} already has another agent id`,
			);
		}
	}

	/** `w<n>`, n = 1 + the session's workers ever (ended ones too); skips taken names. */
	private nextName(sessionId: number): string {
		const { n } = this.db
			.prepare("SELECT count(*) AS n FROM agent_worker WHERE session_id = ?")
			.get(sessionId) as { n: number };
		let next = n + 1;
		while (this.find(sessionId, "name", `w${next}`)) next++;
		return `w${next}`;
	}

	private insert(
		sessionId: number,
		name: string,
		harnessAgentId: string | null,
		agentType: string | null,
		at: string,
	): ResolvedWorker {
		const row = this.db
			.prepare(
				`INSERT INTO agent_worker (session_id, name, harness_agent_id, agent_type, started_at, last_seen_at)
				 VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
			)
			.get(sessionId, name, harnessAgentId, agentType, at, at) as {
			id: number;
		};
		return this.byId(row.id);
	}

	private find(
		sessionId: number,
		column: "name" | "harness_agent_id",
		value: string,
	): ResolvedWorker | null {
		const row = this.db
			.prepare(`${SELECT_WORKER} WHERE session_id = ? AND ${column} = ?`)
			.get(sessionId, value) as WorkerRow | undefined;
		return row ? this.resolved(row) : null;
	}

	private byId(id: number): ResolvedWorker {
		const row = this.db
			.prepare(`${SELECT_WORKER} WHERE id = ?`)
			.get(id) as WorkerRow;
		return this.resolved(row);
	}

	private resolved(row: WorkerRow): ResolvedWorker {
		return {
			...toWorker(row, this.clock()),
			id: row.id,
			session_id: row.session_id,
		};
	}
}
