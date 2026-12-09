import {
	type DateValue,
	type IsValue,
	MAX_RELATIVE_AMOUNT,
	type PrioOp,
	parseQuery,
	type QueryError,
	type QueryFilter,
	type SortField,
	STATUS_ALL,
	type TextTerm,
	type TicketQuery,
} from "@uruk/contract";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { normalizeTicketType, type TicketStatus } from "../model.js";
import { type Condition, inList, whereClause } from "../sql.js";
import {
	BLOCKED_CTE,
	TICKET_SELECT,
	type TicketQueryRow,
	toTicket,
} from "./rollups.js";
import type { ListTickets, Ticket } from "./types.js";

export const DEFAULT_QUERY_LIMIT = 200;

const OPEN: TicketStatus = "open";
const IN_PROGRESS: TicketStatus = "in_progress";
const DEFAULT_STATUSES: readonly TicketStatus[] = [OPEN, IN_PROGRESS];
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
		super(
			"invalid_argument",
			`invalid query: ${errors.map((e) => `${e.message} (at ${e.start}-${e.end})`).join("; ")}`,
		);
	}
}

/** Parses query text, throwing `InvalidQueryError` with the spans of every problem. */
export function parseTicketQuery(text: string): TicketQuery {
	const result = parseQuery(text);
	if (!result.ok) throw new InvalidQueryError(result.errors);
	return result.query;
}

/**
 * The legacy list parameters as a query: status defaults to open (every status
 * with `all`), and only top-level tickets unless `parent` or `all` is given.
 * `tree` has no query form and is rejected.
 */
export function ticketQueryFromList(params: ListTickets): TicketQuery {
	if (params.tree !== undefined) {
		throw new UrukError("invalid_argument", "tree has no query form");
	}
	const filters: QueryFilter[] = [];
	const negated = false;
	if (params.project?.length) {
		filters.push({ key: "project", negated, values: [...params.project] });
	}
	const status: (TicketStatus | typeof STATUS_ALL)[] = params.status?.length
		? [...params.status]
		: params.all
			? [STATUS_ALL]
			: [OPEN];
	filters.push({ key: "status", negated, values: status });
	if (params.type !== undefined) {
		filters.push({
			key: "type",
			negated,
			values: [normalizeTicketType(params.type)],
		});
	}
	if (params.feature !== undefined) {
		filters.push({ key: "feature", negated, values: [params.feature] });
	}
	if (params.parent !== undefined) {
		filters.push({ key: "parent", negated, values: [params.parent] });
	} else if (!params.all) {
		filters.push({ key: "is", negated, values: ["top"] });
	}
	return { filters, text: [], sort: null };
}

/** Tickets matching `query`, one page of them plus the total match count. */
export function queryTickets(
	db: Db,
	query: TicketQuery,
	page: QueryPage,
	refs: QueryRefs,
): QueryResult {
	const limit = page.limit ?? DEFAULT_QUERY_LIMIT;
	const offset = page.offset ?? 0;
	if (!Number.isInteger(limit) || limit < 1) {
		throw new UrukError("invalid_argument", `limit must be >= 1: ${limit}`);
	}
	if (!Number.isInteger(offset) || offset < 0) {
		throw new UrukError("invalid_argument", `offset must be >= 0: ${offset}`);
	}
	const clause = whereClause(conditions(query, refs, Date.now()));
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
		return { tickets: rows.map(toTicket), total: n };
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
		where.push(inList("t.status", DEFAULT_STATUSES));
	}
	const match = ftsMatch(query.text);
	if (match !== null) {
		where.push({
			sql: "t.id IN (SELECT rowid FROM ticket_fts WHERE ticket_fts MATCH ?)",
			params: [match],
		});
	}
	return where;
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
		case "created":
		case "updated": {
			const column = DATE_COLUMN[filter.key];
			return filter.values.map((d) => dateCondition(column, d, at));
		}
	}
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
 * in user input is literal), words prefix-matched, all ANDed. Terms with no
 * letter or digit carry no tokens and are dropped; `null` when none remain.
 * Control characters (which SQLite rejects in a MATCH string) become spaces.
 */
export function ftsMatch(terms: readonly TextTerm[]): string | null {
	const parts = terms
		.map((t) => ({ ...t, value: t.value.replace(CONTROL_CHARS, " ") }))
		.filter((t) => /[\p{L}\p{N}]/u.test(t.value))
		.map((t) => `"${t.value.replaceAll('"', '""')}"${t.phrase ? "" : "*"}`);
	return parts.length ? parts.join(" AND ") : null;
}
