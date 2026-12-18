/**
 * Which agent session a CLI call runs in: the nearest ancestor process whose
 * pid is a registered harness session (not ended) on this host. None means a
 * human at a shell, and nothing is claimed.
 */
import { hostname } from "node:os";
import { type AgentSession, routes } from "@uruk/contract";
import { exec } from "./bin.js";
import type { Ctx } from "./context.js";
import { UsageError } from "./errors.js";

/** pid -> parent pid for every process on this machine. */
export type ProcessTable = () => Promise<ReadonlyMap<number, number>>;

/** The process table from `ps`. */
export const psTable: ProcessTable = async () => {
	const out = await exec("ps", ["-A", "-o", "pid=,ppid="], { label: "ps" });
	const table = new Map<number, number>();
	for (const line of out.split("\n")) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		if (pid !== undefined && ppid !== undefined && pid > 0 && ppid >= 0) {
			table.set(pid, ppid);
		}
	}
	return table;
};

/** The ancestors of `pid`, nearest first, stopping below pid 1 or at a missing or repeated entry. */
export function ancestors(
	pid: number,
	table: ReadonlyMap<number, number>,
): number[] {
	const chain: number[] = [];
	for (let p = table.get(pid); p !== undefined && p > 1; p = table.get(p)) {
		if (chain.includes(p)) break;
		chain.push(p);
	}
	return chain;
}

/**
 * The session of the nearest ancestor in `chain`; among sessions sharing that
 * pid (a reused pid), the most recently seen.
 */
export function nearestSession(
	chain: readonly number[],
	sessions: readonly AgentSession[],
): AgentSession | null {
	for (const pid of chain) {
		const matches = sessions
			.filter((s) => s.pid === pid)
			.sort(
				(a, b) => b.last_seen_at.localeCompare(a.last_seen_at) || b.id - a.id,
			);
		if (matches[0]) return matches[0];
	}
	return null;
}

/**
 * This machine's host name as sessions record it: up to the first `.`
 * (`laptop`, not `laptop.local`), so session names stay short.
 */
export function localHost(name: string = hostname()): string {
	return name.split(".")[0] || name;
}

/** The calling agent session, or null outside one. One request: this host's sessions. */
export async function callingSession(
	ctx: Ctx,
	readTable: ProcessTable = psTable,
): Promise<AgentSession | null> {
	const [table, { data: sessions }] = await Promise.all([
		readTable(),
		ctx.client.call(routes.listSessions, {
			query: { all: "true", host: localHost() },
		}),
	]);
	return nearestSession(ancestors(process.pid, table), sessions);
}

/**
 * The calling session for a status change, or null. A failed lookup (no
 * `ps`, an older server) is a warning on stderr, not an error: the change
 * goes ahead without a session and claims nothing.
 */
export async function optionalSession(
	ctx: Ctx,
	readTable: ProcessTable = psTable,
): Promise<AgentSession | null> {
	try {
		return await callingSession(ctx, readTable);
	} catch (err) {
		process.stderr.write(
			`warning: could not detect agent session: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		return null;
	}
}

/** The calling session's id; a usage error outside a session. */
export async function requireSession(ctx: Ctx): Promise<number> {
	const session = await callingSession(ctx);
	if (session === null) {
		throw new UsageError(
			"not inside an agent session: no ancestor process is a registered agent session on this host (sessions are registered by the uruk agent hooks)",
		);
	}
	return session.id;
}
