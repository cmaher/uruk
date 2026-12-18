/** `<brain>/.dream/state.json`: cached ref checks, the durable-doc review log, harvest cursors. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { DreamError } from "./errors.js";
import { compare } from "./files.js";

export const OUTCOMES = ["unchanged", "changed"] as const;
/** `unchanged`: the doc still matches reality. `changed`: the review found drift. */
export type Outcome = (typeof OUTCOMES)[number];

const uint = z.number().int().nonnegative();

const refStateSchema = z.object({
	state: z.string(),
	/** `true` done, `false` not done, `null` unknown. */
	done: z.boolean().nullable().default(null),
	checked_at: z.string(),
});

const reviewEntrySchema = z.object({
	date: z.string(),
	outcome: z.enum(OUTCOMES),
	note: z.string().nullable().default(null),
	/** Repo name → full commit the doc was checked against (`reviewed --at`). */
	at: z.record(z.string(), z.string()).default({}),
});

const reviewRecordSchema = z.object({
	last_reviewed: z.string(),
	interval_days: z.number().int(),
	/** Most recent last. */
	history: z.array(reviewEntrySchema).default([]),
});

const sessionCursorSchema = z.object({ lines: uint, harvested_at: z.string() });

const harvestStateSchema = z.object({
	/** Transcript path, as `sessionKey` stores it → lines already digested. */
	sessions: z.record(z.string(), sessionCursorSchema).default({}),
	/** Memory files changed at or before this RFC 3339 instant were already listed. */
	memory_as_of: z.string().nullable().default(null),
});

const KNOWN_KEYS = ["refs", "reviews", "last_run", "harvest"];

/** Keys this version doesn't know pass through and are kept on rewrite. */
const stateSchema = z.looseObject({
	refs: z.record(z.string(), refStateSchema).default({}),
	reviews: z.record(z.string(), reviewRecordSchema).default({}),
	last_run: z.string().nullable().default(null),
	harvest: harvestStateSchema.prefault({}),
});

export type RefState = z.infer<typeof refStateSchema>;
export type ReviewEntry = z.infer<typeof reviewEntrySchema>;
export type ReviewRecord = z.infer<typeof reviewRecordSchema>;
export type SessionCursor = z.infer<typeof sessionCursorSchema>;
export type HarvestState = z.infer<typeof harvestStateSchema>;

export interface State {
	refs: Record<string, RefState>;
	reviews: Record<string, ReviewRecord>;
	last_run: string | null;
	harvest: HarvestState;
	/** Keys this version doesn't know, kept on rewrite. */
	extra: Record<string, unknown>;
}

export function emptyState(): State {
	return {
		refs: {},
		reviews: {},
		last_run: null,
		harvest: { sessions: {}, memory_as_of: null },
		extra: {},
	};
}

export function statePath(brain: string): string {
	return join(brain, ".dream", "state.json");
}

/** Load the brain's state; an absent file is the empty state. */
export function loadState(
	brain: string,
	home: string | null = homedir(),
): State {
	const p = statePath(brain);
	let text: string;
	try {
		text = readFileSync(p, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
		throw e;
	}
	return parseState(text, p, home);
}

export function parseState(
	text: string,
	where: string,
	home: string | null,
): State {
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch (e) {
		throw new DreamError(`${where}: ${(e as Error).message}`);
	}
	const parsed = stateSchema.safeParse(doc);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new DreamError(
			`${where}: ${issue?.path.join(".") ?? ""}: ${issue?.message}`,
		);
	}
	const { refs, reviews, last_run, harvest, ...rest } = parsed.data;
	const extra = Object.fromEntries(
		Object.entries(rest).filter(([k]) => !KNOWN_KEYS.includes(k)),
	);
	harvest.sessions = normalizeKeys(harvest.sessions, home);
	return { refs, reviews, last_run, harvest, extra };
}

/** The JSON text ur writes: pretty, sorted maps, empty optionals left out, trailing newline. */
export function serializeState(st: State): string {
	const out: Record<string, unknown> = {
		refs: sorted(st.refs, (r) => ({
			state: r.state,
			done: r.done,
			checked_at: r.checked_at,
		})),
		reviews: sorted(st.reviews, reviewRecordJson),
	};
	if (st.last_run !== null) out.last_run = st.last_run;
	const h = st.harvest;
	if (Object.keys(h.sessions).length > 0 || h.memory_as_of !== null) {
		out.harvest = {
			sessions: sorted(h.sessions, (c) => ({
				lines: c.lines,
				harvested_at: c.harvested_at,
			})),
			...(h.memory_as_of === null ? {} : { memory_as_of: h.memory_as_of }),
		};
	}
	for (const [k, v] of Object.entries(st.extra).sort(([a], [b]) =>
		compare(a, b),
	)) {
		out[k] = sortedDeep(v);
	}
	return `${JSON.stringify(out, null, 2)}\n`;
}

/** Unknown values with every nested object's keys sorted, as ur's `serde_json::Map` writes them. */
function sortedDeep(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortedDeep);
	if (typeof v !== "object" || v === null) return v;
	return Object.fromEntries(
		Object.entries(v)
			.sort(([a], [b]) => compare(a, b))
			.map(([k, x]) => [k, sortedDeep(x)]),
	);
}

export function saveState(brain: string, st: State): void {
	const p = statePath(brain);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, serializeState(st));
}

/** A review record as ur serializes it: empty `note` and `at` left out, `at` sorted. */
export function reviewRecordJson(r: ReviewRecord): Record<string, unknown> {
	return {
		last_reviewed: r.last_reviewed,
		interval_days: r.interval_days,
		history: r.history.map((e) => ({
			date: e.date,
			outcome: e.outcome,
			...(e.note === null ? {} : { note: e.note }),
			...(Object.keys(e.at).length === 0 ? {} : { at: sorted(e.at, (v) => v) }),
		})),
	};
}

function sorted<T, U>(
	map: Record<string, T>,
	f: (v: T) => U,
): Record<string, U> {
	return Object.fromEntries(
		Object.entries(map)
			.sort(([a], [b]) => compare(a, b))
			.map(([k, v]) => [k, f(v)]),
	);
}

/** Per repo, the commit from the most recent review that recorded one, with its date. */
export function latestAt(
	rec: ReviewRecord,
): Map<string, [sha: string, date: string]> {
	const out = new Map<string, [string, string]>();
	for (const e of [...rec.history].reverse()) {
		for (const [repo, sha] of Object.entries(e.at)) {
			if (!out.has(repo)) out.set(repo, [sha, e.date]);
		}
	}
	return out;
}

/**
 * Rewrite every session key to its `sessionKey` form. A key stored by an older version (an
 * absolute path) and its new form are the same session: the cursor that read further wins, so
 * nothing is harvested twice.
 */
export function normalizeKeys(
	sessions: Record<string, SessionCursor>,
	home: string | null,
): Record<string, SessionCursor> {
	const out: Record<string, SessionCursor> = {};
	for (const [k, cursor] of Object.entries(sessions).sort(([a], [b]) =>
		compare(a, b),
	)) {
		const key = sessionKey(k, home);
		const kept = out[key];
		const further =
			kept === undefined ||
			cursor.lines > kept.lines ||
			(cursor.lines === kept.lines &&
				compare(cursor.harvested_at, kept.harvested_at) > 0);
		if (further) out[key] = cursor;
	}
	return out;
}

/**
 * The `harvest.sessions` key for a transcript path, free of the home directory: `state.json` is
 * committed to the brain's repository, which may be shared.
 *
 * A path under `home` becomes `~/rest`; other paths stay absolute. Claude Code names a transcript
 * directory after its working directory with every character that is not an ASCII letter or
 * digit replaced by `-`, so a path component that is the encoded home, or starts with it
 * followed by `-`, has that prefix replaced by `~`. A key already in this form maps to itself.
 */
export function sessionKey(path: string, home: string | null): string {
	if (home === null) return path;
	const h = home.replace(/\/+$/, "");
	if (h === "") return path;
	const relative =
		path === h
			? "~"
			: path.startsWith(`${h}/`)
				? `~/${path.slice(h.length + 1)}`
				: path;
	const encoded = h.replace(/[^A-Za-z0-9]/gu, "-");
	return relative
		.split("/")
		.map((c) => {
			if (!c.startsWith(encoded)) return c;
			const rest = c.slice(encoded.length);
			return rest === "" || rest.startsWith("-") ? `~${rest}` : c;
		})
		.join("/");
}
