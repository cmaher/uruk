import type {
	DateValue,
	MetaValue,
	PrioValue,
	QueryError,
	QueryFilter,
	TicketQuery,
} from "./types.js";

const NEEDS_QUOTES = /[\s,]/;
/** Words that would not lex back as one positive free-text word (`-x` negates, `-` errors). */
const NOT_A_WORD = /^$|^-(?!-)|^-+$|\s|^[A-Za-z_]+:/;

/** A query value, double-quoted when it holds whitespace or a comma. */
export function quote(value: string): string {
	return NEEDS_QUOTES.test(value) ? `"${value}"` : value;
}

function formatValue(filter: QueryFilter, value: unknown): string {
	if (value === null) return "none";
	switch (filter.key) {
		case "prio": {
			const p = value as PrioValue;
			return p.op === "=" ? String(p.value) : `${p.op}${p.value}`;
		}
		case "created":
		case "updated": {
			const d = value as DateValue;
			return d.kind === "relative"
				? `${d.op}${d.amount}${d.unit}`
				: `${d.op}${d.date}`;
		}
		case "meta": {
			const m = value as MetaValue;
			return quote(m.value === null ? m.key : `${m.key}=${m.value}`);
		}
		default:
			return quote(value as string);
	}
}

function formatFilter(filter: QueryFilter): string {
	const values = (filter.values as unknown[]).map((v) =>
		formatValue(filter, v),
	);
	return `${filter.negated ? "-" : ""}${filter.key}:${values.join(",")}`;
}

/**
 * Canonical text for a query: filters in order, then free text, then sort.
 * `parseQuery(formatQuery(q))` yields `q` for any parsed query. For a
 * hand-built query, a text word that would not lex back as a word
 * (containing whitespace, starting with `-`, or shaped like a `key:` term) is emitted as a
 * phrase, so it re-parses as that phrase rather than as other terms; an
 * empty word is emitted as `""`, which fails to parse. Values
 * must not contain `"`, which the grammar cannot express.
 */
export function formatQuery(q: TicketQuery): string {
	const parts = q.filters.map(formatFilter);
	for (const t of q.text) {
		const phrase =
			t.phrase ||
			NOT_A_WORD.test(t.value) ||
			(t.negated && t.value.startsWith("-"));
		const text = phrase ? `"${t.value}"` : t.value;
		parts.push(t.negated ? `-${text}` : text);
	}
	if (q.sort) parts.push(`sort:${q.sort.desc ? "-" : ""}${q.sort.field}`);
	return parts.join(" ");
}

/** The one-line message for parse errors: `invalid query: <message> (at S-E); …`. */
export function queryErrorMessage(errors: readonly QueryError[]): string {
	return `invalid query: ${errors.map((e) => `${e.message} (at ${e.start}-${e.end})`).join("; ")}`;
}
