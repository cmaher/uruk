import {
	formatQuery,
	parseQuery,
	type QueryError,
	type TICKET_STATUSES,
	type TicketQuery,
} from "@uruk/contract";
import { ServerError } from "./errors.js";

/**
 * Statuses a query without a `status:` term matches (core's
 * `DEFAULT_STATUSES` in tickets/query.ts). Contract exports no copy yet, so
 * this is the one CLI mirror; a `status:` term always overrides it.
 */
const DEFAULT_QUERY_STATUSES: (typeof TICKET_STATUSES)[number][] = [
	"open",
	"in_progress",
];

/**
 * Parses query text with the contract parser. A bad query fails exactly like
 * the server's own parse error (exit 1, `invalid_argument`, `(at S-E)` spans),
 * plus `^` markers under the spans in `text`.
 */
export function parseOrThrow(text: string): TicketQuery {
	const result = parseQuery(text);
	if (result.ok) return result.query;
	throw new ServerError(
		"invalid_argument",
		withMarkers(
			`invalid query: ${result.errors.map((e) => `${e.message} (at ${e.start}-${e.end})`).join("; ")}`,
			text,
			result.errors,
		),
	);
}

/** `message`, then `text` with `^` under each span (a zero-width span gets one). */
export function withMarkers(
	message: string,
	text: string,
	spans: readonly Pick<QueryError, "start" | "end">[],
): string {
	const marks = Array.from({ length: text.length + 1 }, () => " ");
	for (const { start, end } of spans) {
		for (let i = start; i < Math.max(end, start + 1); i++) marks[i] = "^";
	}
	return `${message}\n  ${text}\n  ${marks.join("").trimEnd()}`;
}

/** The spans named as `(at S-E)` in a server error message. */
export function spansIn(message: string): { start: number; end: number }[] {
	return [...message.matchAll(/\(at (\d+)-(\d+)\)/g)].map((m) => ({
		start: Number(m[1]),
		end: Number(m[2]),
	}));
}

/**
 * A view's query AND `-q`: the view's filters (with the default status made
 * explicit when it has no `status:` term, so `-q status:closed` narrows it
 * rather than replacing the default), then `-q`'s filters; text terms of
 * both; `-q`'s `sort:` replaces the view's.
 */
export function andQueries(view: TicketQuery, user: TicketQuery): string {
	const viewFilters = view.filters.some((f) => f.key === "status")
		? view.filters
		: [
				...view.filters,
				{
					key: "status" as const,
					negated: false,
					values: [...DEFAULT_QUERY_STATUSES],
				},
			];
	return formatQuery({
		filters: [...viewFilters, ...user.filters],
		text: [...view.text, ...user.text],
		sort: user.sort ?? view.sort,
	});
}

/** Whether the query has a non-negated `project:` term. */
export function hasProjectTerm(query: TicketQuery): boolean {
	return query.filters.some((f) => f.key === "project" && !f.negated);
}
