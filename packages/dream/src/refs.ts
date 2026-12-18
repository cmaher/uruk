/** `refs`: scratch streams, their refs, and when they last changed. */
import { readdirSync, statSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { type Config, fill, type Pattern, type RefKind } from "./config.js";
import * as files from "./files.js";
import { compare, join } from "./files.js";
import type { Layout } from "./layout.js";
import { allMatches } from "./regex.js";

export interface Ref {
	kind: string;
	id: string;
	groups: Record<string, string>;
	/** Set when the value matched none of the kind's patterns (or the kind is unknown). */
	problem?: string;
}

export function refKey(r: Ref): string {
	return `${r.kind}:${r.id}`;
}

export const CHANGE_SOURCES = ["git", "uncommitted", "mtime", "empty"] as const;
/** `git`, `uncommitted`, `mtime` (no history beyond `brain: init`), or `empty`. */
export type ChangeSource = (typeof CHANGE_SOURCES)[number];

export interface Stream {
	entry: string | null;
	frontmatter: boolean;
	status: string | null;
	recorded_refs: Ref[];
	discovered_refs: Ref[];
	/** Frontmatter `ignore_refs`: kept out of `discovered_refs` and never checked. */
	ignored_refs: Ref[];
	unclassified: string[];
	last_change: string | null;
	last_change_source: ChangeSource;
	quiet_days: number | null;
}

/** Status `active` or no status at all: its refs are checked. */
export function isActive(s: Stream): boolean {
	return s.status === null || s.status === "active";
}

export interface RefsReport {
	streams: Record<string, Stream>;
	/** Refs of active streams (status `active` or no frontmatter): what `check` checks. */
	active_refs: Ref[];
}

function makeRef(
	kind: RefKind,
	groups: Record<string, string>,
	text: string,
): Ref {
	const id = (kind.id === null ? null : fill(kind.id, groups)) ?? text;
	return { kind: kind.kind, id, groups };
}

function groupsOf(pat: Pattern, m: RegExpExecArray): Record<string, string> {
	const g: Record<string, string> = { ...pat.set };
	for (const name of pat.regex.names) {
		const v = m.groups?.[name];
		if (v !== undefined) g[name] = v;
	}
	return sortKeys(g);
}

function sortKeys(g: Record<string, string>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(g).sort(([a], [b]) => compare(a, b)),
	);
}

/**
 * Refs in `text`: kinds and patterns in config order; a match overlapping an earlier one is
 * skipped, so a specific pattern listed first wins over a looser one listed later.
 */
export function matchRefs(
	cfg: Config,
	text: string,
): { refs: Ref[]; unclassified: Set<string> } {
	const taken: [number, number][] = [];
	const overlaps = (a: number, b: number) =>
		taken.some(([x, y]) => a < y && x < b);
	const refs: Ref[] = [];
	for (const kind of cfg.kinds) {
		for (const pat of kind.patterns) {
			for (const m of allMatches(pat.regex.regex, text)) {
				const [start, end] = [m.index, m.index + m[0].length];
				if (overlaps(start, end)) continue;
				taken.push([start, end]);
				refs.push(makeRef(kind, groupsOf(pat, m), m[0]));
			}
		}
	}
	const unclassified = new Set<string>();
	if (cfg.unclassified) {
		for (const m of allMatches(cfg.unclassified, text)) {
			const [start, end] = [m.index, m.index + m[0].length];
			if (!overlaps(start, end) && !cfg.ignoreUnclassified(m[0]))
				unclassified.add(m[0]);
		}
	}
	return { refs, unclassified };
}

/** Parse a recorded or given value as a ref of `kindName`. */
export function parseRef(cfg: Config, kindName: string, value: string): Ref {
	const unparsed = (problem: string): Ref => ({
		kind: kindName,
		id: value,
		groups: {},
		problem,
	});
	const kind = cfg.kind(kindName);
	if (!kind) return unparsed("unknown kind");
	for (const pat of kind.patterns) {
		pat.regex.regex.lastIndex = 0;
		const m = pat.regex.regex.exec(value);
		if (m) return makeRef(kind, groupsOf(pat, m), m[0]);
	}
	return unparsed("matches no pattern");
}

/** Immediate children of scratch folders: one stream each (a folder or a single `.md`). */
function streams(brain: string, cfg: Config, layout: Layout): string[] {
	const out: string[] = [];
	for (const folder of layout.folders(cfg, "scratch")) {
		const dir = pathJoin(brain, folder);
		if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
		for (const name of readdirSync(dir)) {
			const isDir = statSync(pathJoin(dir, name), {
				throwIfNoEntry: false,
			})?.isDirectory();
			const isStream = isDir || name.endsWith(".md");
			if (isStream && name !== "CLAUDE.md" && !name.startsWith(".")) {
				out.push(join(folder, name));
			}
		}
	}
	return out.sort(compare);
}

/** The stream's entry file: itself, its `README.md`, or its only `.md` file. */
function entryFile(brain: string, rel: string): string | null {
	const isFile = (r: string) =>
		statSync(pathJoin(brain, r), { throwIfNoEntry: false })?.isFile() ?? false;
	if (isFile(rel)) return rel;
	const readme = join(rel, "README.md");
	if (isFile(readme)) return readme;
	const dir = pathJoin(brain, rel);
	if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
	const mds = readdirSync(dir).filter((n) => n.endsWith(".md"));
	return mds.length === 1 ? join(rel, mds[0] as string) : null;
}

/** Local calendar date `YYYY-MM-DD`. */
export function localDate(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
export function daysBetween(from: string, to: string): number {
	return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

export function lastChange(
	brain: string,
	rel: string,
	initCommits: Set<string>,
	now: Date,
): { date: string | null; source: ChangeSource } {
	const status = files.git(brain, ["status", "--porcelain", "--", rel]);
	if (status !== null && status !== "")
		return { date: localDate(now), source: "uncommitted" };
	const log = files.git(brain, ["log", "--format=%H %cs", "--", rel]) ?? "";
	const commits = files
		.lines(log)
		.map((l) => l.split(" "))
		.filter((p) => p.length >= 2);
	const real = commits.some(([h]) => !initCommits.has(h as string));
	const first = commits[0];
	if (real && first) {
		const date = first.slice(1).join(" ");
		return { date: files.isDate(date) ? date : null, source: "git" };
	}
	const mtimes = files.filesUnder(brain, rel).flatMap((p) => {
		const st = statSync(p, { throwIfNoEntry: false });
		return st ? [st.mtime.getTime()] : [];
	});
	if (mtimes.length === 0) return { date: null, source: "empty" };
	return { date: localDate(new Date(Math.max(...mtimes))), source: "mtime" };
}

function discover(
	brain: string,
	cfg: Config,
	rel: string,
	skip: Set<string>,
): { refs: Ref[]; unclassified: Set<string> } {
	const seen = new Set(skip);
	const refs: Ref[] = [];
	const unclassified = new Set<string>();
	const texts = files
		.filesUnder(brain, rel)
		.map((p) => files.rel(brain, p))
		.filter(files.isText)
		.sort(compare);
	for (const t of texts) {
		const found = matchRefs(cfg, files.read(brain, t));
		for (const u of found.unclassified) unclassified.add(u);
		for (const r of found.refs) {
			if (!seen.has(refKey(r))) {
				seen.add(refKey(r));
				refs.push(r);
			}
		}
	}
	return { refs, unclassified };
}

/** Hashes of `brain: init` commits: history before them is not in git. */
export function initCommits(brain: string): Set<string> {
	const out = files.git(brain, ["log", "--format=%H", "--grep=^brain: init$"]);
	return new Set(out === null ? [] : files.lines(out));
}

export function scan(
	brain: string,
	cfg: Config,
	layout: Layout,
	now: Date,
): RefsReport {
	const today = localDate(now);
	const init = initCommits(brain);
	const streamsOut: Record<string, Stream> = {};
	const active = new Map<string, Ref>();
	for (const rel of streams(brain, cfg, layout)) {
		const entry = entryFile(brain, rel);
		const fm =
			entry === null ? null : files.frontmatter(files.read(brain, entry));
		const parseAll = (list: [string, string][] | undefined) =>
			(list ?? []).map(([k, v]) => parseRef(cfg, k, v));
		const recorded = parseAll(fm?.refs);
		const ignored = parseAll(fm?.ignore_refs);
		// An ignore entry that parses has its canonical key; one that does not keeps
		// `kind:value`, which still matches a discovered ref whose canonical id is that value.
		const skip = new Set([...recorded, ...ignored].map(refKey));
		const found = cfg.raw.discovery.allowed
			? discover(brain, cfg, rel, skip)
			: { refs: [], unclassified: new Set<string>() };
		const changed = lastChange(brain, rel, init, now);
		const stream: Stream = {
			entry,
			frontmatter: fm !== null,
			status: fm?.fields.get("status") ?? null,
			recorded_refs: recorded,
			discovered_refs: found.refs,
			ignored_refs: ignored,
			unclassified: [...found.unclassified].sort(compare),
			last_change: changed.date,
			last_change_source: changed.source,
			quiet_days:
				changed.date === null ? null : daysBetween(changed.date, today),
		};
		if (isActive(stream)) {
			for (const r of [...recorded, ...found.refs]) active.set(refKey(r), r);
		}
		streamsOut[rel] = stream;
	}
	return {
		streams: streamsOut,
		active_refs: [...active.entries()]
			.sort(([a], [b]) => compare(a, b))
			.map(([, r]) => r),
	};
}
