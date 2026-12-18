/**
 * `harvest`: the mechanical half of the Harvest pass.
 *
 * Digests agent transcripts (Claude Code `<session>.jsonl`) and lists changed agent memory files
 * from the directories `[harvest]` in DREAM.md names. Only human prompts and assistant prose are
 * kept: tool calls, tool output, thinking, subagent turns and system reminders are dropped.
 *
 * A file is only considered once it has been idle for `idle_minutes` (the `as_of` cutoff), so
 * live sessions, including the dream run's own, are left for a later run. `record` stores in
 * `state.json` how far each returned session was read and the memory cutoff, so the next call
 * returns only what is new. Printed paths stay absolute; state keys drop the home directory.
 */
import {
	type BigIntStats,
	type Dirent,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { type Config, expand } from "./config.js";
import { compare, lines, parseDate } from "./files.js";
import { expandGlob } from "./glob.js";
import { localDate } from "./refs.js";
import { type SessionCursor, type State, sessionKey } from "./state.js";
import { formatInstant, type Instant, parseInstant } from "./time.js";

const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
/**
 * Rust's `char::is_whitespace` (Unicode White_Space), for `trim` parity: JavaScript's `trim`
 * also strips U+FEFF and keeps U+0085.
 */
const SPACE =
	/[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
/** A lone surrogate, which serde_json rejects in a `\\u` escape and `JSON.parse` accepts. */
const LONE_SURROGATE = /\p{Cs}/u;
const HARNESS_PREFIXES = [
	"<task-notification",
	"<local-command",
	"<command-",
	"Caveat:",
];

export const MESSAGE_ROLES = ["user", "assistant"] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

export const GLOB_KINDS = ["transcripts", "memory"] as const;
export type GlobKind = (typeof GLOB_KINDS)[number];

export interface HarvestReport {
	/** Files changed after this RFC 3339 instant are left for a later run. */
	as_of: string;
	/** Sessions with new messages, oldest first, at most `max_sessions`. */
	sessions: Session[];
	/** Further sessions with unread lines, left for a later run. */
	remaining: number;
	/** Sessions whose new lines held no messages; only their cursor moves. */
	skipped_without_messages: number;
	/** Memory files changed since the previous harvest. */
	memory: MemoryFile[];
	/** How many directories each configured glob matched. */
	globs: GlobMatch[];
	/** Files or directories that could not be read. */
	errors: ReadError[];
}

export interface Session {
	file: string;
	session: string;
	title?: string;
	cwd?: string;
	modified: string;
	/** First unread line (1-based) and last line read. */
	from_line: number;
	through_line: number;
	messages: Message[];
}

export interface Message {
	line: number;
	at?: string;
	role: MessageRole;
	text: string;
	truncated?: true;
}

/** A changed memory file with its text. */
export interface MemoryFile {
	path: string;
	modified: string;
	text: string;
	truncated?: true;
}

export interface GlobMatch {
	glob: string;
	kind: GlobKind;
	dirs: number;
}

export interface ReadError {
	path: string;
	error: string;
}

/**
 * Transcripts the next `harvest` at `asOf` would read (idle, changed since their cursor),
 * without digesting them or writing state; unreadable directories land in `errors`.
 */
export function pendingTranscripts(
	brain: string,
	cfg: Config,
	st: State,
	asOf: Instant,
	home: string | null,
): { paths: string[]; errors: ReadError[] } {
	const errors: ReadError[] = [];
	const paths = transcriptCandidates(
		brain,
		cfg,
		st,
		asOf,
		home,
		[],
		errors,
	).map((c) => c.path);
	return { paths, errors };
}

/** `[harvest] since` as `YYYY-MM-DD` (validated with the config), or null. */
function harvestSince(cfg: Config): string | null {
	const { since } = cfg.raw.harvest;
	return since === null ? null : parseDate(since);
}

/**
 * The transcripts a harvest at `asOf` reads, oldest first: the `[harvest] transcripts`
 * globs (each recorded in `globs`) expanded and filtered by `candidates`.
 */
function transcriptCandidates(
	brain: string,
	cfg: Config,
	st: State,
	asOf: Instant,
	home: string | null,
	globs: GlobMatch[],
	errors: ReadError[],
): Candidate[] {
	const dirs = expandGlobs(
		brain,
		cfg.raw.harvest.transcripts,
		"transcripts",
		globs,
	);
	return candidates(dirs, st, asOf, harvestSince(cfg), home, errors);
}

/** A harvest and the session cursors `recordHarvest` stores. */
export interface Harvested {
	report: HarvestReport;
	cursors: [key: string, lines: number][];
}

interface Candidate {
	path: string;
	modified: Instant;
	fromLine: number;
}

/** The default cutoff: `now` minus the idle window. */
export function defaultAsOf(cfg: Config, now: Date): Instant {
	return (
		BigInt(now.getTime()) * 1_000_000n -
		BigInt(cfg.raw.harvest.idle_minutes) * 60_000_000_000n
	);
}

export function harvest(
	brain: string,
	cfg: Config,
	st: State,
	asOf: Instant,
	home: string | null,
): Harvested {
	const h = cfg.raw.harvest;
	// Compared as `YYYY-MM-DD` (`2026-1-5` is `2026-01-05`).
	const since = harvestSince(cfg);
	const errors: ReadError[] = [];
	const globs: GlobMatch[] = [];
	const transcripts = transcriptCandidates(
		brain,
		cfg,
		st,
		asOf,
		home,
		globs,
		errors,
	);
	const memoryDirs = expandGlobs(brain, h.memory, "memory", globs);

	const sessions: Session[] = [];
	const cursors: [string, number][] = [];
	let remaining = 0;
	let skipped = 0;
	for (const c of transcripts) {
		if (sessions.length === h.max_sessions) {
			remaining += 1;
			continue;
		}
		let s: Session;
		try {
			s = digest(c, h.max_message_chars);
		} catch (e) {
			errors.push({ path: c.path, error: (e as Error).message });
			continue;
		}
		cursors.push([sessionKey(c.path, home), s.through_line]);
		if (s.messages.length === 0) skipped += 1;
		else sessions.push(s);
	}
	const after =
		st.harvest.memory_as_of === null
			? null
			: parseInstant(st.harvest.memory_as_of);
	const inWindow = (m: Instant) =>
		m <= asOf && (after === null || m > after) && onOrAfter(m, since);
	const memory = memoryFiles(memoryDirs, inWindow, h.max_message_chars, errors);
	return {
		report: {
			as_of: formatInstant(asOf),
			sessions,
			remaining,
			skipped_without_messages: skipped,
			memory,
			globs,
			errors,
		},
		cursors,
	};
}

/** Record what a harvest returned: each digested session's cursor and the memory cutoff. */
export function recordHarvest(st: State, h: Harvested): void {
	for (const [key, n] of h.cursors) {
		const cursor: SessionCursor = { lines: n, harvested_at: h.report.as_of };
		st.harvest.sessions[key] = cursor;
	}
	st.harvest.memory_as_of = h.report.as_of;
}

function expandGlobs(
	brain: string,
	patterns: string[],
	kind: GlobKind,
	out: GlobMatch[],
): string[] {
	const dirs = new Set<string>();
	for (const g of patterns) {
		const matched = expandGlob(expand(brain, g)).filter((p) => isDir(p));
		out.push({ glob: g, kind, dirs: matched.length });
		for (const d of matched) dirs.add(d);
	}
	return [...dirs].sort(compare);
}

/**
 * `path`'s metadata, following symlinks; `null` on any error (missing, a symlink loop,
 * unreadable), as Rust's `Path::is_dir` and `is_file` treat it.
 */
function stat(path: string): BigIntStats | null {
	try {
		return statSync(path, { bigint: true });
	} catch {
		return null;
	}
}

function isDir(p: string): boolean {
	return stat(p)?.isDirectory() ?? false;
}

function modified(path: string): Instant | null {
	return stat(path)?.mtimeNs ?? null;
}

function onOrAfter(t: Instant, since: string | null): boolean {
	return since === null || localDate(new Date(Number(t / 1_000_000n))) >= since;
}

/** Transcripts idle since `asOf` that changed since their cursor was written, oldest first. */
function candidates(
	dirs: string[],
	st: State,
	asOf: Instant,
	since: string | null,
	home: string | null,
	errors: ReadError[],
): Candidate[] {
	const out: Candidate[] = [];
	for (const dir of dirs) {
		let names: string[];
		try {
			names = readdirSync(dir);
		} catch (e) {
			errors.push({ path: dir, error: (e as Error).message });
			continue;
		}
		for (const name of names) {
			const path = join(dir, name);
			if (!name.endsWith(".jsonl") || name === ".jsonl") continue;
			if (!stat(path)?.isFile()) continue;
			const m = modified(path);
			if (m === null || m > asOf || !onOrAfter(m, since)) continue;
			const cursor = st.harvest.sessions[sessionKey(path, home)];
			const at = cursor ? parseInstant(cursor.harvested_at) : null;
			if (at !== null && m <= at) continue;
			out.push({ path, modified: m, fromLine: cursor ? cursor.lines + 1 : 1 });
		}
	}
	return out.sort((a, b) =>
		a.modified === b.modified
			? compare(a.path, b.path)
			: a.modified < b.modified
				? -1
				: 1,
	);
}

function digest(c: Candidate, maxChars: number): Session {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(
			readFileSync(c.path),
		);
	} catch (e) {
		throw new Error(`${c.path}: ${(e as Error).message}`);
	}
	const session: Session = {
		file: c.path,
		session: basename(c.path).replace(/\.jsonl$/, ""),
		modified: formatInstant(c.modified),
		from_line: c.fromLine,
		through_line: c.fromLine - 1,
		messages: [],
	};
	lines(text).forEach((line, i) => {
		const n = i + 1;
		session.through_line = n;
		if (n < c.fromLine) return;
		let v: unknown;
		try {
			v = JSON.parse(line);
		} catch {
			return; // Not JSON: a torn or foreign line is skipped, as in ur.
		}
		if (hasLoneSurrogate(v)) return; // Invalid JSON to serde: skipped too.
		absorb(session, n, v);
	});
	for (const m of session.messages) {
		const [t, truncated] = cut(m.text, maxChars);
		m.text = t;
		if (truncated) m.truncated = true;
	}
	return session;
}

/** `text` cut to `max` characters, and whether it was cut. */
function cut(text: string, max: number): [string, boolean] {
	const chars = Array.from(text);
	return chars.length > max
		? [chars.slice(0, max).join(""), true]
		: [text, false];
}

/** `v[k1][k2]...`, or undefined when any step is not an object. */
function get(v: unknown, ...keys: (string | number)[]): unknown {
	let cur = v;
	for (const k of keys) {
		if (typeof cur !== "object" || cur === null) return undefined;
		cur = (cur as Record<string | number, unknown>)[k];
	}
	return cur;
}

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

/** Fold one transcript entry into the session. */
function absorb(session: Session, line: number, v: unknown): void {
	const ty = str(get(v, "type")) ?? "";
	const title = str(get(v, "aiTitle"));
	if (ty === "ai-title" && title !== undefined) {
		session.title = title;
		return;
	}
	const cwd = str(get(v, "cwd"));
	if (session.cwd === undefined && cwd !== undefined) session.cwd = cwd;
	if (ty !== "user" && ty !== "assistant") return;
	if (get(v, "isSidechain") === true || get(v, "isMeta") === true) return;
	if (ty === "user" && !isHuman(v)) return;
	const text = textOf(get(v, "message", "content"));
	if (text === null) return;
	const last = session.messages.at(-1);
	// One assistant turn is spread over several entries (one per content block).
	if (ty === "assistant" && last?.role === "assistant") {
		last.text += `\n\n${text}`;
		return;
	}
	const at = str(get(v, "timestamp"));
	session.messages.push({
		line,
		...(at === undefined ? {} : { at }),
		role: ty,
		text,
	});
}

/**
 * A user entry a person typed: `origin.kind == "human"` when recorded; older transcripts have no
 * `origin`, so harness-generated prompts are excluded by their markers.
 */
function isHuman(v: unknown): boolean {
	const kind = str(get(v, "origin", "kind"));
	if (kind !== undefined) return kind === "human";
	const content = get(v, "message", "content");
	const first = str(content) ?? str(get(content, 0, "text")) ?? "";
	const t = trimRust(first, false);
	return !HARNESS_PREFIXES.some((p) => t.startsWith(p));
}

/**
 * Prose in a message: a string, or its `text` blocks, without `<system-reminder>` blocks. `null`
 * when nothing is left.
 */
function textOf(content: unknown): string | null {
	let raw: string;
	if (typeof content === "string") raw = content;
	else if (Array.isArray(content)) {
		raw = content
			.filter((b) => get(b, "type") === "text")
			.flatMap((b) => {
				const t = str(get(b, "text"));
				return t === undefined ? [] : [t];
			})
			.join("\n\n");
	} else return null;
	const text = trimRust(raw.replace(REMINDER_RE, ""), true);
	return text === "" ? null : text;
}

/** Rust's `trim_start` (or `trim`, with `end`). */
function trimRust(s: string, end: boolean): string {
	let a = 0;
	let b = s.length;
	while (a < b && SPACE.test(s[a] as string)) a += 1;
	while (end && b > a && SPACE.test(s[b - 1] as string)) b -= 1;
	return s.slice(a, b);
}

function hasLoneSurrogate(v: unknown): boolean {
	if (typeof v === "string") return LONE_SURROGATE.test(v);
	if (Array.isArray(v)) return v.some(hasLoneSurrogate);
	if (typeof v !== "object" || v === null) return false;
	return Object.entries(v).some(
		([k, x]) => LONE_SURROGATE.test(k) || hasLoneSurrogate(x),
	);
}

function memoryFiles(
	dirs: string[],
	inWindow: (m: Instant) => boolean,
	maxChars: number,
	errors: ReadError[],
): MemoryFile[] {
	const out: MemoryFile[] = [];
	for (const dir of dirs) {
		const found: string[] = [];
		try {
			walkFiles(dir, found);
		} catch (e) {
			errors.push({ path: dir, error: (e as Error).message });
		}
		for (const f of found) {
			const m = modified(f);
			if (m === null || !inWindow(m)) continue;
			let raw: string;
			try {
				raw = readFileSync(f).toString("utf8");
			} catch (e) {
				errors.push({ path: f, error: (e as Error).message });
				continue;
			}
			const [text, truncated] = cut(raw, maxChars);
			out.push({
				path: f,
				modified: formatInstant(m),
				text,
				...(truncated ? { truncated: true as const } : {}),
			});
		}
	}
	return out.sort((a, b) => compare(a.path, b.path));
}

/** Every regular file under `dir`, not following symlinked directories. */
function walkFiles(dir: string, out: string[]): void {
	const entries: Dirent[] = readdirSync(dir, { withFileTypes: true });
	for (const e of entries) {
		const p = join(dir, e.name);
		if (e.isDirectory()) walkFiles(p, out);
		else if (e.isFile() && e.name !== ".DS_Store") out.push(p);
	}
}
