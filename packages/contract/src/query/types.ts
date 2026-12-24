import type { TICKET_STATUSES, TICKET_TYPES } from "../tickets.js";

type TicketType = (typeof TICKET_TYPES)[number];
type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Canonical filter keys. `priority` is accepted as an alias of `prio`. */
export const QUERY_KEYS = [
	"project",
	"status",
	"type",
	"prio",
	"feature",
	"parent",
	"under",
	"repo",
	"meta",
	"is",
	"claimed",
	"holder",
	"worker",
	"created",
	"updated",
	"sort",
] as const;
export type QueryKey = (typeof QUERY_KEYS)[number];
export const QUERY_KEY_ALIASES: Readonly<Record<string, QueryKey>> = {
	priority: "prio",
};

/** Mirrors core's ticket type aliases; parsing normalises them. */
export const QUERY_TYPE_ALIASES: Readonly<Record<string, TicketType>> = {
	task: "task",
	code: "task",
	epic: "task",
	t: "task",
	c: "task",
	design: "design",
	d: "design",
	reminder: "reminder",
	r: "reminder",
};

export const STATUS_ALL = "all";
/** Statuses a query without a `status:` term matches; a `status:` term always overrides them. */
export const DEFAULT_QUERY_STATUSES: readonly TicketStatus[] = [
	"open",
	"in_progress",
	"in_review",
];
export const IS_VALUES = ["blocked", "ready", "top"] as const;
export type IsValue = (typeof IS_VALUES)[number];
/** `claimed:yes` matches tickets an agent session holds (stale claims too). */
export const CLAIMED_VALUES = ["yes", "no"] as const;
export type ClaimedValue = (typeof CLAIMED_VALUES)[number];
export const SORT_FIELDS = [
	"priority",
	"rank",
	"updated",
	"created",
	"title",
] as const;
export type SortField = (typeof SORT_FIELDS)[number];

export const PRIO_OPS = ["=", "<", "<=", ">", ">="] as const;
export type PrioOp = (typeof PRIO_OPS)[number];
export interface PrioValue {
	op: PrioOp;
	value: number;
}

/** Largest relative date amount per unit (about 100 years). */
export const MAX_RELATIVE_AMOUNT: Readonly<Record<"d" | "h", number>> = {
	d: 36_500,
	h: 876_000,
};

/**
 * `relative`: `<N` is newer than N units ago, `>N` older. `absolute`: a UTC
 * calendar day; `>=` from its start, `<=` through its end (no local time zones).
 */
export type DateValue =
	| { kind: "relative"; op: "<" | ">"; amount: number; unit: "d" | "h" }
	| { kind: "absolute"; op: "<=" | ">="; date: string };

export interface MetaValue {
	key: string;
	/** `null` means "has the key" (any value). */
	value: string | null;
}

/**
 * One `[-]key:v1,v2` term. Values are ORed; separate filters are ANDed;
 * a negated filter excludes tickets matching any of its values.
 * `null` values stand for `none`.
 */
export type QueryFilter = { negated: boolean } & (
	| { key: "project"; values: string[] }
	| { key: "status"; values: (TicketStatus | typeof STATUS_ALL)[] }
	| { key: "type"; values: TicketType[] }
	| { key: "prio"; values: PrioValue[] }
	| { key: "feature"; values: (string | null)[] }
	| { key: "parent"; values: (string | null)[] }
	| { key: "under"; values: string[] }
	| { key: "repo"; values: (string | null)[] }
	| { key: "meta"; values: MetaValue[] }
	| { key: "is"; values: IsValue[] }
	| { key: "claimed"; values: ClaimedValue[] }
	/** The holding session's harness, host or full name (`claude@laptop#3`); `none` = unheld. */
	| { key: "holder"; values: (string | null)[] }
	/**
	 * The claim's worker: `none` (null) = claimed with no worker, `quiet` = a quiet worker or a
	 * stale session, else a worker name.
	 */
	| { key: "worker"; values: (string | null)[] }
	| { key: "created" | "updated"; values: DateValue[] }
);
export type FilterKey = QueryFilter["key"];

/**
 * A bare word or a `"quoted phrase"`; all text terms are ANDed. A negated
 * term (`-word`, `-"some phrase"`) excludes the tickets it would match.
 */
export interface TextTerm {
	value: string;
	phrase: boolean;
	negated: boolean;
}

export interface QuerySort {
	field: SortField;
	desc: boolean;
}

export interface TicketQuery {
	filters: QueryFilter[];
	text: TextTerm[];
	/** `null` = default (priority ascending). */
	sort: QuerySort | null;
}

/** Offsets into the query string; `end` is exclusive. */
export interface QueryError {
	message: string;
	start: number;
	end: number;
}

export type ParseResult =
	| { ok: true; query: TicketQuery }
	| { ok: false; errors: QueryError[] };
