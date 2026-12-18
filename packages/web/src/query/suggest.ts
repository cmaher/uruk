import {
	IS_VALUES,
	QUERY_KEYS,
	SORT_FIELDS,
	STATUS_ALL,
	TICKET_STATUSES,
	TICKET_TYPES,
} from "@uruk/contract";
import { resolveKey } from "./edit.js";

export const DATE_PRESETS = ["<1d", "<7d", "<30d", ">30d", ">90d"] as const;
const MAX_SUGGESTIONS = 10;

/** Values the bar can offer per key without asking the API. */
export const STATIC_VALUES: Readonly<Record<string, readonly string[]>> = {
	status: [...TICKET_STATUSES, STATUS_ALL],
	type: TICKET_TYPES,
	prio: ["0", "1", "2", "3", "4"],
	is: IS_VALUES,
	sort: [...SORT_FIELDS, ...SORT_FIELDS.map((f) => `-${f}`)],
	created: DATE_PRESETS,
	updated: DATE_PRESETS,
	feature: ["none"],
	parent: ["none"],
	repo: ["none"],
};

export interface Suggestion {
	label: string;
	/** The draft after accepting it. */
	insert: string;
}

/** Values known from the API (project keys, feature IDs). */
export interface SuggestContext {
	project?: readonly string[];
	feature?: readonly string[];
	/** Display text per project key; typing a `project:` value matches it too. */
	projectLabels?: Readonly<Record<string, string>>;
}

const KEY_DRAFT = /^(-?)([a-z_]*)$/i;
const VALUE_DRAFT = /^(-?)([a-z_]+):(.*)$/i;

/**
 * Autocomplete for the draft term: key names while typing a key, then the
 * key's values for the last comma-separated part (skipping ones already given).
 */
export function suggest(
	draft: string,
	context: SuggestContext = {},
): Suggestion[] {
	const keyMatch = KEY_DRAFT.exec(draft);
	if (keyMatch) {
		const [, dash = "", prefix = ""] = keyMatch;
		if (!prefix && !dash) return [];
		return QUERY_KEYS.filter((k) => k.startsWith(prefix.toLowerCase()))
			.slice(0, MAX_SUGGESTIONS)
			.map((k) => ({ label: `${dash}${k}:`, insert: `${dash}${k}:` }));
	}
	const valueMatch = VALUE_DRAFT.exec(draft);
	if (!valueMatch) return [];
	const [, dash = "", typed = "", rest = ""] = valueMatch;
	const key = resolveKey(typed.toLowerCase());
	const fromApi = key === "project" || key === "feature" ? context[key] : [];
	const known = [...(STATIC_VALUES[key] ?? []), ...(fromApi ?? [])];
	const given = rest.split(",");
	const partial = (given.pop() ?? "").toLowerCase();
	const head = `${dash}${typed}:${given.map((v) => `${v},`).join("")}`;
	const labels = key === "project" ? (context.projectLabels ?? {}) : {};
	const labelOf = (v: string) => (Object.hasOwn(labels, v) && labels[v]) || v;
	return known
		.filter(
			(v) =>
				(v.toLowerCase().startsWith(partial) ||
					(key === "project" && labelOf(v).toLowerCase().includes(partial))) &&
				!given.includes(v),
		)
		.slice(0, MAX_SUGGESTIONS)
		.map((v) => ({ label: labelOf(v), insert: `${head}${v}` }));
}
