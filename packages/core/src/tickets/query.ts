import {
	type ClaimedValue,
	type DateValue,
	DEFAULT_QUERY_STATUSES,
	type IsValue,
	MAX_RELATIVE_AMOUNT,
	type PrioOp,
	parseQuery,
	type QueryError,
	type QueryFilter,
	queryErrorMessage,
	type SortField,
	STATUS_ALL,
	type TextTerm,
	type TicketQuery,
} from "@uruk/contract";
import {
	before,
	QUIET_AFTER_MS,
	STALE_AFTER_MS,
	sessionNameSql,
} from "../agents/presence.js";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import type { TicketStatus } from "../model.js";
import { type Condition, inList, whereClause } from "../sql.js";
import {
	BLOCKED_CTE,
	TICKET_SELECT,
	type TicketQueryRow,
	toTicket,
} from "./rollups.js";
import type { Ticket } from "./types.js";

export const DEFAULT_QUERY_LIMIT = 200;

const OPEN: TicketStatus = "open";
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const HOUR_MS = 3_600_000;
const UNIT_MS = { h: HOUR_MS, d: 24 * HOUR_MS } as const;

/** SQL comparison operators for each parsed operator; never user text. */
const PRIO_SQL: Readonly<Record<PrioOp, string>> = {
	"=": "=",
	"<": "<",
	"<=": "<=",
	">": ">",
	">=": ">=",
};
const SORT_SQL: Readonly<Record<SortField, string>> = {
	priority: "t.priority",
	rank: "t.rank",
	updated: "t.updated_at",
	created: "t.created_at",
	title: "t.title COLLATE NOCASE",
};
const IS_SQL: Readonly<Record<IsValue, Condition>> = {
	blocked: { sql: "t.id IN (SELECT id FROM blocked)", params: [] },
	ready: {
		sql: "t.status = ? AND t.id NOT IN (SELECT id FROM blocked)",
		params: [OPEN],
	},
	top: { sql: "t.parent_id IS NULL", params: [] },
};
const CLAIMED_SQL: Readonly<Record<ClaimedValue, Condition>> = {
	yes: {
		sql: "EXISTS (SELECT 1 FROM ticket_claim c WHERE c.ticket_id = t.id)",
		params: [],
	},
	no: {
		sql: "NOT EXISTS (SELECT 1 FROM ticket_claim c WHERE c.ticket_id = t.id)",
		params: [],
	},
};
/** The claim's session by harness, host or `<harness>@<host>#<id>` name, ignoring case. */
const HOLDER_SQL = `EXISTS (SELECT 1 FROM ticket_claim c JOIN agent_session s ON s.id = c.session_id
	WHERE c.ticket_id = t.id AND (s.harness = ? COLLATE NOCASE OR s.host = ? COLLATE NOCASE
	  OR ${sessionNameSql("s")} = ? COLLATE NOCASE))`;
const WORKER_NONE_SQL = `EXISTS (SELECT 1 FROM ticket_claim c
	WHERE c.ticket_id = t.id AND c.worker_id IS NULL)`;
/** A claim whose worker is quiet or whose session is stale. */
const WORKER_QUIET_SQL = `EXISTS (SELECT 1 FROM ticket_claim c JOIN agent_session s ON s.id = c.session_id
	LEFT JOIN agent_worker w ON w.id = c.worker_id
	WHERE c.ticket_id = t.id AND (s.last_seen_at < ? OR w.last_seen_at < ?))`;
const WORKER_NAME_SQL = `EXISTS (SELECT 1 FROM ticket_claim c JOIN agent_worker w ON w.id = c.worker_id
	WHERE c.ticket_id = t.id AND w.name = ? COLLATE NOCASE)`;
const SCOPE_KEYS: ReadonlySet<QueryFilter["key"]> = new Set([
	"project",
	"parent",
	"under",
	"feature",
]);
const DATE_COLUMN = { created: "t.created_at", updated: "t.updated_at" };

export interface QueryPage {
	/** Positive; default `DEFAULT_QUERY_LIMIT`. */
	limit?: number | undefined;
	/** Non-negative; default 0. */
	offset?: number | undefined;
}

export interface QueryResult {
	/** One page of matches. */
	tickets: Ticket[];
	/** Every match, ignoring the page. */
	total: number;
}

/** Ref resolvers; each throws `not_found` for an unknown ref. Internal ids — never serialize. */
export interface QueryRefs {
	projectId(key: string): number;
	ticketId(ref: string): number;
	featureId(ref: string): number;
}

/** `invalid_argument` for query text that does not parse; `errors` holds each span. */
export class InvalidQueryError extends UrukError {
	constructor(readonly errors: QueryError[]) {
		super("invalid_argument", queryErrorMessage(errors));
	}
}

/** Parses query text, throwing `InvalidQueryError` with the spans of every problem. */
export function parseTicketQuery(text: string): TicketQuery {
	const result = parseQuery(text);
	if (!result.ok) throw new InvalidQueryError(result.errors);
	return result.query;
}

/** Tickets matching `query`, one page of them plus the total match count. */
export function queryTickets(
	db: Db,
	query: TicketQuery,
	page: QueryPage,
	refs: QueryRefs,
	at: Date,
): QueryResult {
	const limit = page.limit ?? DEFAULT_QUERY_LIMIT;
	const offset = page.offset ?? 0;
	if (!Number.isInteger(limit) || limit < 1) {
		throw new UrukError("invalid_argument", `limit must be >= 1: ${limit}`);
	}
	if (!Number.isInteger(offset) || offset < 0) {
		throw new UrukError("invalid_argument", `offset must be >= 0: ${offset}`);
	}
	const clause = whereClause(conditions(query, refs, at.getTime()));
	const sort = query.sort ?? { field: "priority", desc: false };
	const order = [
		`${SORT_SQL[sort.field]} ${sort.desc ? "DESC" : "ASC"}`,
		...(sort.field === "priority" ? [] : ["t.priority"]),
		...(sort.field === "rank" ? [] : ["t.rank"]),
		"t.id",
	].join(", ");
	return db.transaction(() => {
		const rows = db
			.prepare(
				`WITH RECURSIVE ${BLOCKED_CTE}
				 ${TICKET_SELECT} FROM ticket t ${clause.sql}
				 ORDER BY ${order} LIMIT ? OFFSET ?`,
			)
			.all(...clause.params, limit, offset) as TicketQueryRow[];
		const { n } = db
			.prepare(
				`WITH RECURSIVE ${BLOCKED_CTE}
				 SELECT count(*) AS n FROM ticket t ${clause.sql}`,
			)
			.get(...clause.params) as { n: number };
		return { tickets: rows.map((row) => toTicket(row, at)), total: n };
	})();
}

/** Every filter ANDed, the default status when none is given, and the text match. */
function conditions(
	query: TicketQuery,
	refs: QueryRefs,
	at: number,
): Condition[] {
	const where: Condition[] = [];
	for (const filter of query.filters) {
		const alternatives = valueConditions(filter, refs, at);
		if (alternatives === null) continue;
		const any = alternatives.map((c) => `(${c.sql})`).join(" OR ");
		where.push({
			// coalesce: a NULL comparison must still count as "no match" when negated.
			sql: filter.negated ? `NOT coalesce(${any}, 0)` : any,
			params: alternatives.flatMap((c) => c.params),
		});
	}
	if (!query.filters.some((f) => f.key === "status")) {
		where.push(inList("t.status", DEFAULT_QUERY_STATUSES));
	}
	// Archived projects' tickets show only in scoped queries (see `scoped`).
	if (!query.filters.some(scoped)) {
		where.push({
			sql: "t.project_id NOT IN (SELECT id FROM project WHERE archived_at IS NOT NULL)",
			params: [],
		});
	}
	const match = ftsMatch(query.text.filter((t) => !t.negated));
	if (match !== null) {
		where.push({
			sql: "t.id IN (SELECT rowid FROM ticket_fts WHERE ticket_fts MATCH ?)",
			params: [match],
		});
	}
	const excluded = ftsMatch(
		query.text.filter((t) => t.negated),
		"OR",
	);
	if (excluded !== null) {
		where.push({
			sql: "t.id NOT IN (SELECT rowid FROM ticket_fts WHERE ticket_fts MATCH ?)",
			params: [excluded],
		});
	}
	return where;
}

/**
 * A non-negated project, parent, under or feature term naming at least one
 * thing (not just `none`): it picks tickets deliberately, archived ones too.
 */
function scoped(filter: QueryFilter): boolean {
	return (
		!filter.negated &&
		SCOPE_KEYS.has(filter.key) &&
		(filter.values as readonly unknown[]).some((value) => value !== null)
	);
}

/** One condition per value (ORed by the caller); `null` when the filter matches everything. */
function valueConditions(
	filter: QueryFilter,
	refs: QueryRefs,
	at: number,
): Condition[] | null {
	switch (filter.key) {
		case "project":
			return filter.values.map((key) =>
				eq("t.project_id", refs.projectId(key)),
			);
		case "status":
			return filter.values.includes(STATUS_ALL)
				? null
				: filter.values.map((s) => eq("t.status", s));
		case "type":
			return filter.values.map((type) => eq("t.type", type));
		case "prio":
			return filter.values.map((p) => ({
				sql: `t.priority ${PRIO_SQL[p.op]} ?`,
				params: [p.value],
			}));
		case "feature":
			return filter.values.map((ref) =>
				ref === null
					? isNull("t.feature_id")
					: eq("t.feature_id", refs.featureId(ref)),
			);
		case "parent":
			return filter.values.map((ref) =>
				ref === null
					? isNull("t.parent_id")
					: eq("t.parent_id", refs.ticketId(ref)),
			);
		case "under":
			return filter.values.map((ref) => ({
				sql: `t.id IN (WITH RECURSIVE under_ids(id) AS (
					SELECT id FROM ticket WHERE parent_id = ?
					UNION SELECT c.id FROM ticket c JOIN under_ids u ON c.parent_id = u.id
				) SELECT id FROM under_ids)`,
				params: [refs.ticketId(ref)],
			}));
		case "repo":
			return filter.values.map((name) =>
				name === null
					? isNull("t.repo_id")
					: {
							sql: "t.repo_id IN (SELECT id FROM repo WHERE name = ?)",
							params: [name],
						},
			);
		case "meta":
			return filter.values.map((m) =>
				m.value === null
					? {
							sql: "EXISTS (SELECT 1 FROM meta m WHERE m.ticket_id = t.id AND m.key = ?)",
							params: [m.key],
						}
					: {
							sql: "EXISTS (SELECT 1 FROM meta m WHERE m.ticket_id = t.id AND m.key = ? AND m.value = ?)",
							params: [m.key, m.value],
						},
			);
		case "is":
			return filter.values.map((v) => IS_SQL[v]);
		case "claimed":
			return filter.values.map((v) => CLAIMED_SQL[v]);
		case "holder":
			return filter.values.map((holder) =>
				holder === null
					? CLAIMED_SQL.no
					: { sql: HOLDER_SQL, params: [holder, holder, holder] },
			);
		case "worker":
			return filter.values.map((worker) => workerCondition(worker, at));
		case "created":
		case "updated": {
			const column = DATE_COLUMN[filter.key];
			return filter.values.map((d) => dateCondition(column, d, at));
		}
	}
}

function workerCondition(worker: string | null, at: number): Condition {
	if (worker === null) return { sql: WORKER_NONE_SQL, params: [] };
	if (worker.toLowerCase() === "quiet") {
		const now = new Date(at);
		return {
			sql: WORKER_QUIET_SQL,
			params: [before(now, STALE_AFTER_MS), before(now, QUIET_AFTER_MS)],
		};
	}
	return { sql: WORKER_NAME_SQL, params: [worker] };
}

function eq(column: string, value: unknown): Condition {
	return { sql: `${column} = ?`, params: [value] };
}

function isNull(column: string): Condition {
	return { sql: `${column} IS NULL`, params: [] };
}

/**
 * `<Nd` is newer than N days ago, `>Nd` older; `>=D` is from the start of day
 * D (UTC), `<=D` through its end.
 */
function dateCondition(column: string, d: DateValue, at: number): Condition {
	if (d.kind === "relative") {
		if (
			!Number.isSafeInteger(d.amount) ||
			d.amount < 0 ||
			d.amount > MAX_RELATIVE_AMOUNT[d.unit]
		) {
			throw new UrukError(
				"invalid_argument",
				`relative date amount out of range: ${d.amount}${d.unit}`,
			);
		}
		const cutoff = new Date(at - d.amount * UNIT_MS[d.unit]).toISOString();
		return {
			sql: `julianday(${column}) ${d.op === "<" ? ">" : "<"} julianday(?)`,
			params: [cutoff],
		};
	}
	return d.op === ">="
		? { sql: `julianday(${column}) >= julianday(?)`, params: [d.date] }
		: {
				sql: `julianday(${column}) < julianday(?, '+1 day')`,
				params: [d.date],
			};
}

/**
 * The text terms as an FTS5 query: every term a quoted string (so FTS syntax
 * in user input is literal), words prefix-matched, joined by `op` (ANDed for
 * the terms a ticket must match, ORed for the ones that exclude it). Terms
 * with no letter or digit carry no tokens and are dropped; `null` when none
 * remain. Control characters (which SQLite rejects in a MATCH string) become spaces.
 */
export function ftsMatch(
	terms: readonly TextTerm[],
	op: "AND" | "OR" = "AND",
): string | null {
	const parts = terms
		.map((t) => ({ ...t, value: t.value.replace(CONTROL_CHARS, " ") }))
		.filter((t) => /[\p{L}\p{N}]/u.test(t.value))
		.map((t) => `"${t.value.replaceAll('"', '""')}"${t.phrase ? "" : "*"}`);
	return parts.length ? parts.join(` ${op} `) : null;
}
