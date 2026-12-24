import type { TicketQuery } from "@uruk/contract";
import type { ClaimManager, ClaimOptions } from "../agents/claims.js";
import type { Clock } from "../agents/presence.js";
import type { Db } from "../db.js";
import { type ErrorCode, UrukError } from "../errors.js";
import {
	DEFAULT_PRIORITY,
	normalizeTicketType,
	PRIORITIES,
	type Priority,
	parseTicketStatus,
	requireTitle,
	type TicketStatus,
} from "../model.js";
import { now } from "../paths.js";
import { FEATURE_SCOPE, planId } from "../planning/ids.js";
import type { ProjectManager } from "../projects.js";
import {
	appendRank,
	type RankScope,
	type RankTarget,
	rankNextTo,
} from "../rank.js";
import type { RepoManager } from "../repos.js";
import { ancestorIds, type Condition, inList } from "../sql.js";
import { type MovedTicket, moveTickets } from "./move.js";
import {
	allocateSeq,
	selectActivities,
	selectEdges,
	selectMeta,
	selectTickets,
	selectTree,
} from "./queries.js";
import { type QueryPage, type QueryResult, queryTickets } from "./query.js";
import { CLOSED } from "./rollups.js";
import type {
	CreateTicket,
	ListTickets,
	Ticket,
	TicketDetail,
	TicketListItem,
	TicketRow,
	UpdateTicket,
} from "./types.js";

const OPEN: TicketStatus = "open";
const IN_PROGRESS: TicketStatus = "in_progress";
const TO_VERIFY: TicketStatus = "to_verify";
/** Tickets are siblings when they share `parent_id` (top-level: across all projects). */
const RANK_SCOPE: RankScope = { table: "ticket", parentColumn: "parent_id" };

export class TicketManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
		private readonly repos: RepoManager,
		private readonly claims: ClaimManager,
		private readonly clock: Clock,
	) {}

	/** Internal ID for a live external ID (`gs-42`) or a retired alias. Internal ids — never serialize. */
	resolve(ref: string): number {
		const dash = ref.lastIndexOf("-");
		const seq = ref.slice(dash + 1);
		// Only the canonical form is live: `ic-07109` is never `ic-7109`, so it
		// can name an imported ur ticket through its alias.
		if (dash > 0 && /^[1-9]\d*$/.test(seq)) {
			const live = this.db
				.prepare(
					"SELECT t.id FROM ticket t JOIN project p ON p.id = t.project_id WHERE p.key = ? AND t.seq = ?",
				)
				.get(ref.slice(0, dash), Number(seq)) as { id: number } | undefined;
			if (live) return live.id;
		}
		const alias = this.db
			.prepare("SELECT ticket_id AS id FROM ticket_alias WHERE alias = ?")
			.get(ref) as { id: number } | undefined;
		if (!alias) throw new UrukError("not_found", `ticket ${ref} not found`);
		return alias.id;
	}

	/** The stored row for an internal ID. Internal ids — never serialize. */
	row(id: number): TicketRow {
		const row = this.db.prepare("SELECT * FROM ticket WHERE id = ?").get(id) as
			| TicketRow
			| undefined;
		if (!row) throw new UrukError("not_found", "ticket not found");
		return row;
	}

	/** The client view of an internal ID. */
	ticket(id: number): Ticket {
		const [ticket] = selectTickets(
			this.db,
			[{ sql: "t.id = ?", params: [id] }],
			this.clock(),
		);
		if (!ticket) throw new UrukError("not_found", "ticket not found");
		return ticket;
	}

	create(input: CreateTicket): Ticket {
		const project = this.projects.row(input.project);
		const title = requireTitle(input.title);
		const type = normalizeTicketType(input.type ?? "task");
		const priority = validPriority(input.priority ?? DEFAULT_PRIORITY);
		const parentId = input.parent ? this.parentId(input.parent) : null;
		const repoId = input.repo ? this.repoId(project.key, input.repo) : null;
		const featureId = input.feature ? this.featureId(input.feature) : null;
		const id = this.db.transaction(() => {
			const seq = allocateSeq(this.db, project.id);
			const rank = appendRank(this.db, RANK_SCOPE, parentId);
			const at = now();
			const result = this.db
				.prepare(
					`INSERT INTO ticket (project_id, seq, repo_id, feature_id, parent_id, type, priority,
					  rank, title, body, branch, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					project.id,
					seq,
					repoId,
					featureId,
					parentId,
					type,
					priority,
					rank,
					title,
					input.body ?? "",
					input.branch ?? null,
					at,
					at,
				);
			return Number(result.lastInsertRowid);
		})();
		return this.ticket(id);
	}

	/** The ticket's ID followed by its ancestors' IDs, nearest first. */
	lineage(ref: string): string[] {
		const ids = ancestorIds(this.db, "ticket", this.resolve(ref));
		const external = this.db.prepare(
			"SELECT p.key || '-' || t.seq AS id FROM ticket t JOIN project p ON p.id = t.project_id WHERE t.id = ?",
		);
		return ids.map((id) => (external.get(id) as { id: string }).id);
	}

	get(ref: string): TicketDetail {
		const id = this.resolve(ref);
		return {
			...this.ticket(id),
			meta: selectMeta(this.db, id),
			edges: selectEdges(this.db, id),
			activities: selectActivities(this.db, id),
		};
	}

	update(ref: string, input: UpdateTicket): Ticket {
		const current = this.row(this.resolve(ref));
		if (input.sessionId !== undefined) this.claims.session(input.sessionId);
		const next: TicketRow = { ...current };
		if (input.title !== undefined) next.title = requireTitle(input.title);
		if (input.body !== undefined) next.body = input.body;
		if (input.type !== undefined) next.type = normalizeTicketType(input.type);
		if (input.priority !== undefined) {
			next.priority = validPriority(input.priority);
		}
		if (input.branch !== undefined) next.branch = input.branch;
		if (input.repo !== undefined) {
			next.repo_id =
				input.repo === null
					? null
					: this.repoId(this.ticket(current.id).project, input.repo);
		}
		if (input.feature !== undefined) {
			next.feature_id =
				input.feature === null ? null : this.featureId(input.feature);
		}
		if (input.parent !== undefined) {
			next.parent_id =
				input.parent === null ? null : this.parentId(input.parent, current.id);
		}
		if (input.status !== undefined) {
			const status = parseTicketStatus(input.status);
			if (status === CLOSED && current.status !== CLOSED && !input.force) {
				this.assertNoOpenChildren(current.id, ref);
			}
			next.status = status;
		}
		this.db.transaction(() => {
			if (next.parent_id !== current.parent_id) {
				next.rank = appendRank(this.db, RANK_SCOPE, next.parent_id, current.id);
			}
			this.db
				.prepare(
					`UPDATE ticket SET title = ?, body = ?, type = ?, status = ?, priority = ?, branch = ?,
					  repo_id = ?, feature_id = ?, parent_id = ?, rank = ?, updated_at = ? WHERE id = ?`,
				)
				.run(
					next.title,
					next.body,
					next.type,
					next.status,
					next.priority,
					next.branch,
					next.repo_id,
					next.feature_id,
					next.parent_id,
					next.rank,
					now(),
					current.id,
				);
			// After the row update, so a closed ticket reopened as in_progress can be claimed.
			if (input.status !== undefined) {
				this.applyClaim(current.id, current.status, next.status, input);
			}
		})();
		return this.ticket(current.id);
	}

	list(query: ListTickets = {}): TicketListItem[] {
		const where: Condition[] = [];
		const projects = query.project ?? [];
		if (projects.length) {
			const ids = projects.map((key) => this.projects.row(key).id);
			where.push(inList("t.project_id", ids));
		}
		const statuses = (query.status ?? (query.all ? [] : [OPEN])).map(
			parseTicketStatus,
		);
		if (statuses.length) where.push(inList("t.status", statuses));
		if (query.type !== undefined) {
			where.push({
				sql: "t.type = ?",
				params: [normalizeTicketType(query.type)],
			});
		}
		if (query.feature !== undefined) {
			where.push({
				sql: "t.feature_id = ?",
				params: [this.featureId(query.feature, "not_found")],
			});
		}
		if (query.tree !== undefined) {
			return selectTree(this.db, this.resolve(query.tree), where, this.clock());
		}
		if (query.parent !== undefined) {
			where.push({
				sql: "t.parent_id = ?",
				params: [this.resolve(query.parent)],
			});
		} else if (!query.all) {
			where.push({ sql: "t.parent_id IS NULL", params: [] });
		}
		return selectTickets(this.db, where, this.clock());
	}

	/** One page of tickets matching a parsed query, plus the total match count. */
	query(query: TicketQuery, page: QueryPage = {}): QueryResult {
		return queryTickets(
			this.db,
			query,
			page,
			{
				projectId: (key) => this.projects.row(key).id,
				ticketId: (ref) => this.resolve(ref),
				featureId: (ref) => this.featureId(ref, "not_found"),
			},
			this.clock(),
		);
	}

	/** Gives the ticket to agent session `sessionId` (see `ClaimManager.claim`). */
	claim(ref: string, sessionId: number, options: ClaimOptions = {}): Ticket {
		const id = this.resolve(ref);
		this.claims.claim(id, sessionId, options);
		return this.ticket(id);
	}

	/** Releases the ticket held by agent session `sessionId`; false when nothing was held. */
	release(ref: string, sessionId: number): boolean {
		return this.claims.release(this.resolve(ref), sessionId);
	}

	/**
	 * Moves the ticket (and by default its descendants in the same project) to
	 * `projectKey` in one transaction; old IDs keep resolving as aliases.
	 */
	move(
		ref: string,
		projectKey: string,
		options: { children?: boolean | undefined } = {},
	): { moved: MovedTicket[] } {
		const root = this.row(this.resolve(ref));
		const target = this.projects.row(projectKey);
		return {
			moved: moveTickets(this.db, root, target, options.children ?? true),
		};
	}

	/** Places the ticket directly before or after a sibling (same parent). */
	rank(ref: string, target: RankTarget): Ticket {
		const resolve = (r: string) => this.resolve(r);
		return this.ticket(
			rankNextTo(this.db, RANK_SCOPE, resolve(ref), target, resolve),
		);
	}

	/**
	 * Internal ID of a feature ref (`mcraft-F3`, `F-93`); `code` (default invalid_argument, for
	 * a ref inside a request body) when it doesn't exist. Internal ids — never serialize.
	 */
	private featureId(ref: string, code: ErrorCode = "invalid_argument"): number {
		return planId(this.db, FEATURE_SCOPE, ref, code);
	}

	private parentId(ref: string, childId?: number): number {
		let id: number;
		try {
			id = this.resolve(ref);
		} catch (err) {
			if (err instanceof UrukError && err.code === "not_found") {
				throw new UrukError("invalid_parent", `parent ${ref} not found`);
			}
			throw err;
		}
		if (
			childId !== undefined &&
			ancestorIds(this.db, "ticket", id).includes(childId)
		) {
			throw new UrukError(
				"cycle",
				`parent ${ref} would make the ticket its own ancestor`,
			);
		}
		return id;
	}

	private repoId(projectKey: string, name: string): number {
		const repo = this.repos.find(this.projects.row(projectKey).id, name);
		if (!repo) {
			throw new UrukError(
				"invalid_argument",
				`repo ${name} does not belong to project ${projectKey}`,
			);
		}
		return repo.id;
	}

	/**
	 * in_progress from a session claims; closed, to_verify, and moving back to
	 * open, release; in_review (and open to open) keep the claim.
	 */
	private applyClaim(
		id: number,
		from: TicketStatus,
		status: TicketStatus,
		input: UpdateTicket,
	): void {
		const by = input.sessionId ?? null;
		if (status === IN_PROGRESS && by !== null) {
			this.claims.claim(id, by, {
				force: input.force,
				worker: input.worker,
				noWorker: input.noWorker,
			});
		} else if (status === CLOSED) {
			this.claims.releaseOnStatus(id, "close", by);
		} else if (status === TO_VERIFY) {
			this.claims.releaseOnStatus(id, "to_verify", by);
		} else if (status === OPEN && from !== OPEN) {
			this.claims.releaseOnStatus(id, "reopen", by);
		}
	}

	private assertNoOpenChildren(id: number, ref: string): void {
		const open = this.db
			.prepare(
				"SELECT count(*) AS n FROM ticket WHERE parent_id = ? AND status != ?",
			)
			.get(id, CLOSED) as { n: number };
		if (open.n > 0) {
			throw new UrukError(
				"conflict",
				`ticket ${ref} has ${open.n} unclosed children; close them or pass force`,
			);
		}
	}
}

function validPriority(value: number): Priority {
	if (!(PRIORITIES as readonly number[]).includes(value)) {
		throw new UrukError(
			"invalid_argument",
			`priority must be one of ${PRIORITIES.join(", ")}: ${value}`,
		);
	}
	return value as Priority;
}
