import { formatPlanRef, parsePlanRef } from "../plan-ref.js";
import { TICKET_STATUSES, type TICKET_TYPES } from "../tickets.js";
import { type QueryTerm, termsOf } from "./terms.js";
import {
	CLAIMED_VALUES,
	type ClaimedValue,
	type DateValue,
	type FilterKey,
	IS_VALUES,
	type IsValue,
	MAX_RELATIVE_AMOUNT,
	type MetaValue,
	type ParseResult,
	PRIO_OPS,
	type PrioOp,
	type PrioValue,
	QUERY_KEY_ALIASES,
	QUERY_KEYS,
	QUERY_TYPE_ALIASES,
	type QueryError,
	type QueryFilter,
	type QueryKey,
	type QuerySort,
	SORT_FIELDS,
	type SortField,
	STATUS_ALL,
	type TicketQuery,
} from "./types.js";

type TicketType = (typeof TICKET_TYPES)[number];
type TicketStatus = (typeof TICKET_STATUSES)[number];

/** A value parser returns the parsed value, or an error message. */
type ValueParser<T> = (text: string) => T | { error: string };

const NONE = "none";
const PROJECT_KEY = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;
const COMPARATOR = /^([<>=!]+)(.*)$/;
const RELATIVE_DATE = /^(\d+)([dh])$/;
const ABSOLUTE_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function fail(error: string): { error: string } {
	return { error };
}

function oneOf<T extends string>(
	allowed: readonly T[],
	what: string,
): ValueParser<T> {
	return (text) => {
		const v = text.toLowerCase();
		return (allowed as readonly string[]).includes(v)
			? (v as T)
			: fail(`unknown ${what}: ${text} (expected ${allowed.join(", ")})`);
	};
}

function orNone<T>(parse: ValueParser<T>): ValueParser<T | null> {
	return (text) => (text.toLowerCase() === NONE ? null : parse(text));
}

const parseProject: ValueParser<string> = (text) => {
	const v = text.toLowerCase();
	return PROJECT_KEY.test(v) ? v : fail(`bad project key: ${text}`);
};

/** Any ref, kept verbatim: retired aliases vary in shape and core resolves them exactly. */
const parseTicketRef: ValueParser<string> = (text) => text;

/** A decimal integer that survives `String(Number(digits))` unchanged. */
function safeInteger(digits: string): number | null {
	const n = Number(digits);
	return Number.isSafeInteger(n) ? n : null;
}

const parseFeature: ValueParser<string> = (text) => {
	const ref = parsePlanRef("F", text);
	return ref
		? formatPlanRef("F", ref)
		: fail(`bad feature ref: ${text} (expected <project>-F<n> or F-<n>)`);
};

const parseType: ValueParser<TicketType> = (text) => {
	const v = text.toLowerCase();
	const type = Object.hasOwn(QUERY_TYPE_ALIASES, v)
		? QUERY_TYPE_ALIASES[v]
		: undefined;
	return (
		type ??
		fail(
			`unknown type: ${text} (expected ${Object.keys(QUERY_TYPE_ALIASES).join(", ")})`,
		)
	);
};

const parseStatus = oneOf<TicketStatus | typeof STATUS_ALL>(
	[...TICKET_STATUSES, STATUS_ALL],
	"status",
);

/** Splits a leading comparator (`<`, `>=`, ...) off a value. */
function splitComparator(text: string): {
	op: string | undefined;
	rest: string;
} {
	const m = COMPARATOR.exec(text);
	return m ? { op: m[1], rest: m[2] ?? "" } : { op: undefined, rest: text };
}

const parsePrio: ValueParser<PrioValue> = (text) => {
	const { op = "=", rest } = splitComparator(text);
	if (!(PRIO_OPS as readonly string[]).includes(op)) {
		return fail(`bad comparator: ${op} (expected ${PRIO_OPS.join(", ")})`);
	}
	if (!/^[0-4]$/.test(rest)) return fail(`priority must be 0-4: ${rest}`);
	return { op: op as PrioOp, value: Number(rest) };
};

const parseDate: ValueParser<DateValue> = (text) => {
	const { op, rest } = splitComparator(text);
	if (op === undefined)
		return fail(`date needs a comparator: ${text} (e.g. <7d, >=2026-01-31)`);
	const rel = RELATIVE_DATE.exec(rest);
	if (rel) {
		if (op !== "<" && op !== ">") {
			return fail(`bad comparator: ${op} (relative dates take < or >)`);
		}
		const amount = safeInteger(rel[1] ?? "");
		const unit = rel[2] as "d" | "h";
		if (amount === null || amount > MAX_RELATIVE_AMOUNT[unit]) {
			return fail(
				`amount too large: ${rel[1]}${unit} (at most ${MAX_RELATIVE_AMOUNT[unit]}${unit})`,
			);
		}
		return { kind: "relative", op, amount, unit };
	}
	const abs = ABSOLUTE_DATE.exec(rest);
	if (abs) {
		if (op !== "<=" && op !== ">=") {
			return fail(`bad comparator: ${op} (absolute dates take <= or >=)`);
		}
		const d = new Date(`${rest}T00:00:00Z`);
		if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rest) {
			return fail(`invalid date: ${rest}`);
		}
		return { kind: "absolute", op, date: rest };
	}
	return fail(`bad date: ${rest} (expected Nd, Nh or YYYY-MM-DD)`);
};

const parseMeta: ValueParser<MetaValue> = (text) => {
	const eq = text.indexOf("=");
	if (eq < 0) return { key: text, value: null };
	if (eq === 0) return fail("meta key is empty");
	if (eq === text.length - 1)
		return fail("meta value is empty (use meta:key to match any value)");
	return { key: text.slice(0, eq), value: text.slice(eq + 1) };
};

const parseIs = oneOf<IsValue>(IS_VALUES, "is value");
const parseClaimed = oneOf<ClaimedValue>(CLAIMED_VALUES, "claimed value");
const parseSortField = oneOf<SortField>(SORT_FIELDS, "sort field");

const parseRepo: ValueParser<string> = (text) => text;

const FILTER_PARSERS: { [K in FilterKey]: ValueParser<unknown> } = {
	project: parseProject,
	status: parseStatus,
	type: parseType,
	prio: parsePrio,
	feature: orNone(parseFeature),
	parent: orNone(parseTicketRef),
	under: (text) =>
		text.toLowerCase() === NONE
			? fail("under takes a ticket ref, not none")
			: parseTicketRef(text),
	repo: orNone(parseRepo),
	meta: parseMeta,
	is: parseIs,
	claimed: parseClaimed,
	holder: orNone((text) => text),
	worker: orNone((text) => text),
	created: parseDate,
	updated: parseDate,
};

function resolveKey(key: string): QueryKey | null {
	const alias = Object.hasOwn(QUERY_KEY_ALIASES, key)
		? QUERY_KEY_ALIASES[key]
		: undefined;
	if (alias) return alias;
	return (QUERY_KEYS as readonly string[]).includes(key)
		? (key as QueryKey)
		: null;
}

/** Parses query text; every problem is reported with its span. */
export function parseQuery(s: string): ParseResult {
	const query: TicketQuery = { filters: [], text: [], sort: null };
	const errors: QueryError[] = [];
	for (const term of termsOf(s)) {
		if (term.error) {
			errors.push(term.error);
		} else if (term.key === null) {
			query.text.push({
				value: term.values[0]?.text ?? "",
				phrase: term.phrase,
				negated: term.negated,
			});
		} else {
			parseKeyTerm(term, term.key, query, errors);
		}
	}
	return errors.length > 0 ? { ok: false, errors } : { ok: true, query };
}

function parseKeyTerm(
	term: QueryTerm,
	typedKey: string,
	query: TicketQuery,
	errors: QueryError[],
): void {
	const termError = (message: string) =>
		errors.push({ message, start: term.start, end: term.end });
	const key = resolveKey(typedKey);
	if (key === null) {
		errors.push({
			message: `unknown key: ${typedKey} (expected ${QUERY_KEYS.join(", ")}, priority)`,
			start: term.keyStart,
			end: term.keyEnd,
		});
		return;
	}
	const empty = term.values.filter((v) => v.text === "");
	for (const v of empty) {
		errors.push({
			message: `empty value for ${key}`,
			start: v.start,
			end: v.end,
		});
	}
	if (empty.length > 0) return;
	if (key === "sort") {
		const sort = parseSort(term, query, termError);
		if (sort) query.sort = sort;
		return;
	}
	const values: unknown[] = [];
	for (const v of term.values) {
		const parsed = FILTER_PARSERS[key](v.text);
		if (isFailure(parsed)) {
			errors.push({ message: parsed.error, start: v.start, end: v.end });
		} else {
			values.push(parsed);
		}
	}
	if (values.length < term.values.length) return;
	if (key === "status" && term.negated && values.includes(STATUS_ALL)) {
		termError("status:all cannot be negated");
		return;
	}
	query.filters.push({ key, negated: term.negated, values } as QueryFilter);
}

function parseSort(
	term: QueryTerm,
	query: TicketQuery,
	termError: (message: string) => void,
): QuerySort | null {
	if (term.negated) {
		termError("sort cannot be negated (use sort:-field for descending)");
	} else if (query.sort !== null) {
		termError("sort given more than once");
	} else if (term.values.length > 1) {
		termError("sort takes one field");
	} else {
		const text = term.values[0]?.text ?? "";
		const desc = text.startsWith("-");
		const field = parseSortField(desc ? text.slice(1) : text);
		if (!isFailure(field)) return { field, desc };
		termError(field.error);
	}
	return null;
}

function isFailure(v: unknown): v is { error: string } {
	return typeof v === "object" && v !== null && "error" in v;
}
