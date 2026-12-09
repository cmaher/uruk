import {
	formatQuery,
	parseQuery,
	QUERY_KEY_ALIASES,
	type QueryError,
	type QueryTerm,
} from "@uruk/contract";

export type Canonical =
	| { ok: true; value: string }
	| { ok: false; errors: QueryError[] };

/** The contract's canonical form of a query string, or its parse errors. */
export function canonical(text: string): Canonical {
	const parsed = parseQuery(text);
	return parsed.ok
		? { ok: true, value: formatQuery(parsed.query) }
		: { ok: false, errors: parsed.errors };
}

/** The canonical key for a typed key (`priority` → `prio`). */
export function resolveKey(key: string): string {
	return QUERY_KEY_ALIASES[key] ?? key;
}

const NEEDS_QUOTES = /[\s,]/;

/** `[-]key:v1,v2`, quoting values with spaces or commas; "" when there are no values. */
export function termText(
	negated: boolean,
	key: string,
	values: readonly string[],
): string {
	const parts = values.filter((v) => v !== "");
	if (parts.length === 0) return "";
	const quoted = parts.map((v) => (NEEDS_QUOTES.test(v) ? `"${v}"` : v));
	return `${negated ? "-" : ""}${key}:${quoted.join(",")}`;
}

/** `text` with `term`'s span replaced (an empty replacement removes the term). */
export function replaceTerm(
	text: string,
	term: Pick<QueryTerm, "start" | "end">,
	replacement: string,
): string {
	return `${text.slice(0, term.start)}${replacement}${text.slice(term.end)}`
		.replace(/\s+/g, " ")
		.trim();
}

export function appendTerm(text: string, term: string): string {
	return `${text} ${term}`.replace(/\s+/g, " ").trim();
}

/** Error spans that overlap `[start, end)`. */
export function errorsIn(
	errors: readonly QueryError[],
	start: number,
	end: number,
): QueryError[] {
	return errors.filter((e) => e.start < end && e.end > start);
}
