/** `check` / `try`: run declared check commands and classify the result. */
import { spawn } from "node:child_process";
import { type Config, fill, fillEscaped } from "./config.js";
import { compare } from "./files.js";
import { isActive, type Ref, type RefsReport, refKey } from "./refs.js";
import { compileRust } from "./regex.js";
import type { State } from "./state.js";

/** How long a check command may run before its state is `timeout`. */
export const TIMEOUT_MS = 60_000;
const WORKERS = 8;

export const TICKET_STATUSES = ["open", "closed", "missing"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/**
 * Resolves a ticket id natively (uruk) instead of running the DREAM.md check command. A closed
 * ticket is done and an open one is not; a missing one is unknown, so a typo is rechecked next
 * time and left for a human. Errors propagate: nothing is recorded.
 */
export type TicketLookup = (id: string) => Promise<TicketStatus>;

export interface CheckOptions {
	ticketLookup?: TicketLookup;
	/** Check command timeout (default `TIMEOUT_MS`). */
	timeoutMs?: number;
	/** The ref kind `ticketLookup` resolves (default `ticket`). */
	ticketKind?: string;
}

export const DEFAULT_TICKET_KIND = "ticket";

export interface Checked {
	state: string;
	done: boolean | null;
	checked_at: string;
	/** Reused from `state.json` (already done), not re-run. */
	cached: boolean;
}

export const SOURCES = ["recorded", "discovered"] as const;
/** `recorded`: in the stream's frontmatter `refs`. `discovered`: found in its text. */
export type Source = (typeof SOURCES)[number];

/** One active stream a ref belongs to. */
export interface StreamRef {
	stream: string;
	source: Source;
}

/** A checked ref and the active streams it came from. */
export interface RefResult extends Checked {
	streams: StreamRef[];
}

export interface Summary {
	total: number;
	done: number;
	not_done: number;
	/** `done` is `null`: the check failed or the state is not declared done or not done. */
	unknown: number;
	/** Reused from `state.json` rather than re-run (counted in `done` too). */
	cached: number;
}

/** A ref whose done-ness is unknown, with the state that says why. */
export interface UnknownRef {
	ref: string;
	state: string;
	streams: StreamRef[];
}

/** `check` output: totals, the unknown refs, and every ref's detail. */
export interface CheckReport {
	summary: Summary;
	unknown: UnknownRef[];
	refs: Record<string, RefResult>;
}

/** Ref key → the active streams that record or discover it, sorted by stream. */
export function attribution(report: RefsReport): Map<string, StreamRef[]> {
	const out = new Map<string, StreamRef[]>();
	const names = Object.keys(report.streams).sort(compare);
	for (const name of names) {
		const stream = report.streams[name];
		if (!stream || !isActive(stream)) continue;
		const tagged: [Ref, Source][] = [
			...stream.recorded_refs.map((r): [Ref, Source] => [r, "recorded"]),
			...stream.discovered_refs.map((r): [Ref, Source] => [r, "discovered"]),
		];
		for (const [r, source] of tagged) {
			const list = out.get(refKey(r)) ?? [];
			list.push({ stream: name, source });
			out.set(refKey(r), list);
		}
	}
	return out;
}

/** Join check results with stream attribution and count them. */
export function summarize(
	results: Map<string, Checked>,
	streams: Map<string, StreamRef[]>,
): CheckReport {
	const summary: Summary = {
		total: 0,
		done: 0,
		not_done: 0,
		unknown: 0,
		cached: 0,
	};
	const unknown: UnknownRef[] = [];
	const refs: Record<string, RefResult> = {};
	for (const [key, checked] of [...results].sort(([a], [b]) => compare(a, b))) {
		const attributed = streams.get(key) ?? [];
		summary.total += 1;
		if (checked.cached) summary.cached += 1;
		if (checked.done === true) summary.done += 1;
		else if (checked.done === false) summary.not_done += 1;
		else {
			summary.unknown += 1;
			unknown.push({
				ref: key,
				state: checked.state,
				streams: [...attributed],
			});
		}
		refs[key] = { ...checked, streams: attributed };
	}
	return { summary, unknown, refs };
}

/** Whether `r` is resolved by the injected ticket lookup rather than a check command. */
function viaLookup(
	r: Ref,
	opts: CheckOptions,
): opts is CheckOptions & { ticketLookup: TicketLookup } {
	return (
		opts.ticketLookup !== undefined &&
		r.kind === (opts.ticketKind ?? DEFAULT_TICKET_KIND)
	);
}

/**
 * The argv a ref's check would run, or `null` if the kind has no check, a placeholder has no
 * value, or the ref is resolved by the ticket lookup.
 */
export function argv(
	cfg: Config,
	r: Ref,
	opts: CheckOptions = {},
): string[] | null {
	if (viaLookup(r, opts)) return null;
	const check = cfg.kind(r.kind)?.check;
	if (!check) return null;
	const out: string[] = [];
	for (const a of check) {
		const filled = fill(a, r.groups);
		if (filled === null) return null;
		out.push(filled);
	}
	return out;
}

/**
 * `[state, done]` for one ref; `done` is `null` (unknown) for anything not declared done or not
 * done. A failing check command never throws: failures become states like `missing-command` or
 * `exit-1`. A failing ticket lookup does throw.
 */
export async function runOne(
	cfg: Config,
	r: Ref,
	opts: CheckOptions = {},
): Promise<[string, boolean | null]> {
	const kind = cfg.kind(r.kind);
	if (!kind) return ["unknown-kind", null];
	if (viaLookup(r, opts)) {
		if (r.problem !== undefined) return ["unparsed", null];
		const status = await opts.ticketLookup(r.id);
		return [status, status === "missing" ? null : status === "closed"];
	}
	if (kind.check === null) return ["uncheckable", null];
	const cmd = argv(cfg, r);
	if (cmd === null) return ["unparsed", null];
	const result = await run(cmd, opts.timeoutMs ?? TIMEOUT_MS);
	if (!result.ok) return [result.state, null];
	let state: string;
	if (kind.state !== null) {
		const s = extract(kind.state, r.groups, result.stdout);
		if (s === null) return ["unrecognized", null];
		state = s;
	} else {
		state = (result.stdout.split("\n")[0] ?? "").trim();
	}
	const done = kind.done.includes(state)
		? true
		: kind.not_done.includes(state)
			? false
			: null;
	return [state, done];
}

function extract(
	pattern: string,
	groups: Record<string, string>,
	stdout: string,
): string | null {
	let re: RegExp;
	try {
		re = compileRust(`(?m)${fillEscaped(pattern, groups)}`).regex;
	} catch {
		// A group value can make a validated pattern uncompilable only in theory; ur treats any
		// failure here as an unrecognized state, and so does this port.
		return null;
	}
	re.lastIndex = 0;
	const m = re.exec(stdout);
	if (!m) return null;
	return (m[1] ?? m[0]).trim();
}

type RunResult = { ok: true; stdout: string } | { ok: false; state: string };

/** Run argv with a timeout; stdout on exit 0, else a state naming the failure. */
function run(cmd: string[], timeoutMs: number): Promise<RunResult> {
	return new Promise((resolve) => {
		const [file, ...args] = cmd as [string, ...string[]];
		// Its own process group, so a timeout kills whatever the command started too: a shell's
		// child holding stdout open would otherwise keep `close` from ever firing.
		const child = spawn(file, args, {
			stdio: ["ignore", "pipe", "ignore"],
			detached: true,
		});
		const chunks: Buffer[] = [];
		let settled = false;
		const settle = (r: RunResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(r);
		};
		const timer = setTimeout(() => {
			if (child.pid !== undefined) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch (e) {
					// The group already exited between the timer firing and the kill.
					if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
				}
			}
			child.stdout.destroy();
			settle({ ok: false, state: "timeout" });
		}, timeoutMs);
		child.stdout.on("data", (c: Buffer) => chunks.push(c));
		child.on("error", (e: NodeJS.ErrnoException) => {
			settle({
				ok: false,
				state: e.code === "ENOENT" ? "missing-command" : "spawn-failed",
			});
		});
		child.on("close", (code) => {
			if (code === 0) {
				settle({
					ok: true,
					stdout: Buffer.concat(chunks).toString("utf8").trim(),
				});
			} else if (code !== null) settle({ ok: false, state: `exit-${code}` });
			else settle({ ok: false, state: "killed" });
		});
	});
}

/** Check every ref not already cached as done, eight at a time. */
export async function checkAll(
	cfg: Config,
	refs: Ref[],
	state: State,
	today: string,
	opts: CheckOptions = {},
): Promise<Map<string, Checked>> {
	const out = new Map<string, Checked>();
	const todo: Ref[] = [];
	for (const r of refs) {
		const c = state.refs[refKey(r)];
		if (c && c.done === true) {
			out.set(refKey(r), {
				state: c.state,
				done: c.done,
				checked_at: c.checked_at,
				cached: true,
			});
		} else {
			todo.push(r);
		}
	}
	for (let i = 0; i < todo.length; i += WORKERS) {
		const chunk = todo.slice(i, i + WORKERS);
		const results = await Promise.all(chunk.map((r) => runOne(cfg, r, opts)));
		chunk.forEach((r, j) => {
			const [st, done] = results[j] as [string, boolean | null];
			out.set(refKey(r), { state: st, done, checked_at: today, cached: false });
		});
	}
	return out;
}

export function record(
	state: State,
	results: Map<string, Checked>,
	today: string,
): void {
	for (const [key, c] of results) {
		state.refs[key] = {
			state: c.state,
			done: c.done,
			checked_at: c.checked_at,
		};
	}
	state.last_run = today;
}
