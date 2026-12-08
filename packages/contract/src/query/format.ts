import type {
	DateValue,
	MetaValue,
	PrioValue,
	QueryFilter,
	TicketQuery,
} from "./types.js";

const NEEDS_QUOTES = /[\s,]/;

function quote(value: string): string {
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
 * `parseQuery(formatQuery(q))` yields `q` for any parsed query. Values must
 * not contain `"`, which the grammar cannot express.
 */
export function formatQuery(q: TicketQuery): string {
	const parts = q.filters.map(formatFilter);
	for (const t of q.text) parts.push(t.phrase ? `"${t.value}"` : t.value);
	if (q.sort) parts.push(`sort:${q.sort.desc ? "-" : ""}${q.sort.field}`);
	return parts.join(" ");
}
