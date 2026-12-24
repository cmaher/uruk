/** What each hook event does against the server, harness-independent. */
import {
	type AgentSession,
	type HeartbeatResponse,
	type HeldTicket,
	routes,
} from "@uruk/contract";
import { exec } from "../bin.js";
import type { Client } from "../client.js";
import { oneLine } from "../output.js";
import type { HarnessAdapter, HookEvent, HookInput } from "./types.js";

/** A process and its `ps -o comm=` basename. */
export interface Proc {
	pid: number;
	name: string;
}

export interface FlowDeps {
	client: Client;
	host: string;
	/** This process's ancestors, nearest first. */
	ancestry(): Promise<Proc[]>;
	/** The checked-out branch of a directory, or null. */
	branch(cwd: string): Promise<string | null>;
	/** The harness process's environment: `REX_BLOCK`/`REX_SERVER` locate its Rex pane. */
	env: NodeJS.ProcessEnv;
	/** Records a failure the event survives (hook.log). */
	warn(err: unknown): void;
}

/** Runs `event`; returns the lines to tell the agent (none: stay silent). */
export async function runEvent(
	adapter: HarnessAdapter,
	event: HookEvent,
	input: HookInput,
	deps: FlowDeps,
): Promise<string[]> {
	if (event === "start") return started(adapter, input, deps);
	const session = await findSession(adapter, input, deps);
	if (event === "worker-start")
		return workerStarted(adapter, input, session, deps);
	if (event === "worker-end") return workerEnded(adapter, input, session, deps);
	if (input.agentId) return workerBeat(adapter, input, session, deps);
	if (event === "turn-end") {
		// Not registered (or ended): nothing to mark, and nothing to wake.
		if (session) {
			await deps.client.call(routes.turnEndSession, {
				params: { id: String(session.id) },
			});
		}
		return [];
	}
	if (event === "end") {
		if (!session)
			throw new Error(`no live session for ${describe(adapter, input)}`);
		await deps.client.call(routes.endSession, {
			params: { id: String(session.id) },
		});
		return [];
	}
	// beat: a session the server never saw (or pruned) registers now and is told who it is.
	if (!session) return started(adapter, input, deps);
	await followHarness(adapter, input, session, deps);
	// The heartbeat marks the mail it returns read: nothing may throw after it.
	const data = await heartbeat(session, deps);
	const revival = data.revived
		? [
				`Your uruk session ${session.name} had lapsed (no heartbeat for 30 minutes) and is live again; other sessions could take its claims meanwhile.`,
				holding(data.claims),
			]
		: [];
	return [...revival, ...mailLines(data)];
}

/** Starts the subagent's worker (registering its session if unknown); tells it who it is. */
async function workerStarted(
	adapter: HarnessAdapter,
	input: HookInput,
	found: AgentSession | null,
	deps: FlowDeps,
): Promise<string[]> {
	const agentId = requireAgent(input);
	const session = found ?? (await register(adapter, input, deps));
	const { data: worker } = await deps.client.call(routes.startWorker, {
		params: { id: String(session.id) },
		body: { harness_agent_id: agentId, agent_type: input.agentType },
	});
	return [
		`You are uruk worker ${session.name}/${worker.name} (a subagent of ${session.name}). When you take a ticket: uruk ticket claim <id> --worker ${worker.name} (or uruk ticket update <id> --status in_progress --worker ${worker.name}). Set --status to_verify when your work needs a human check; never close tickets you were not told to close.`,
	];
}

/** Ends the subagent's worker; a session or worker uruk never saw is a logged failure. */
async function workerEnded(
	adapter: HarnessAdapter,
	input: HookInput,
	session: AgentSession | null,
	deps: FlowDeps,
): Promise<string[]> {
	const agentId = requireAgent(input);
	if (!session)
		throw new Error(`no live session for ${describe(adapter, input)}`);
	await deps.client.call(routes.endWorker, {
		params: { id: String(session.id), worker: agentId },
	});
	return [];
}

/**
 * A subagent's tool call: marks its worker (the server makes an unknown one
 * and ignores an ended one) and says nothing. It never heartbeats the
 * session, so the session's mail stays for the main agent.
 */
async function workerBeat(
	adapter: HarnessAdapter,
	input: HookInput,
	found: AgentSession | null,
	deps: FlowDeps,
): Promise<string[]> {
	const session = found ?? (await register(adapter, input, deps));
	await deps.client.call(routes.beatWorker, {
		params: { id: String(session.id), worker: requireAgent(input) },
	});
	return [];
}

function requireAgent(input: HookInput): string {
	if (!input.agentId) throw new Error("hook input has no agent_id");
	return input.agentId;
}

/**
 * A resumed conversation (agy fires no SessionStart then) runs under a new
 * harness process: point the session at it, so CLI calls inside find it.
 * Runs before the heartbeat, and a failure is only logged, so it never costs
 * the beat its mail.
 */
async function followHarness(
	adapter: HarnessAdapter,
	input: HookInput,
	session: AgentSession,
	deps: FlowDeps,
): Promise<void> {
	try {
		const pid = await harnessPid(adapter, deps);
		if (pid !== null && pid !== session.pid) {
			await register(adapter, input, deps, pid);
		}
	} catch (err) {
		deps.warn(err);
	}
}

/** Registers the session; tells it who it is, how to claim and mail, and its pending mail. */
async function started(
	adapter: HarnessAdapter,
	input: HookInput,
	deps: FlowDeps,
): Promise<string[]> {
	const session = await register(adapter, input, deps);
	return [...startLines(session), ...mailLines(await heartbeat(session, deps))];
}

/** Heartbeats the session, which also takes (marks read) its oldest pending mail. */
async function heartbeat(
	session: AgentSession,
	deps: FlowDeps,
): Promise<HeartbeatResponse> {
	const { data } = await deps.client.call(routes.heartbeatSession, {
		params: { id: String(session.id) },
	});
	return data;
}

/** One line per delivered message (line breaks and controls folded, so none can fake another line), then how to read the rest. */
export function mailLines(
	data: Pick<HeartbeatResponse, "messages" | "more">,
): string[] {
	const lines = data.messages.map(
		(m) =>
			`[uruk mail] from ${oneLine(m.from ?? "human")}${m.ticket ? ` re ${oneLine(m.ticket)}` : ""}: ${oneLine(m.body)}`,
	);
	if (data.more > 0) lines.push(`+${data.more} more, run uruk agent inbox`);
	return lines;
}

/** The nearest ancestor that is the harness process, or null. */
async function harnessPid(
	adapter: HarnessAdapter,
	deps: FlowDeps,
): Promise<number | null> {
	const proc = (await deps.ancestry()).find(
		(p) => p.name === adapter.processName,
	);
	return proc?.pid ?? null;
}

/** Registers (or refreshes) the session for harness process `pid` (default: the nearest). */
async function register(
	adapter: HarnessAdapter,
	input: HookInput,
	deps: FlowDeps,
	knownPid?: number,
): Promise<AgentSession> {
	const pid = knownPid ?? (await harnessPid(adapter, deps));
	if (pid === null) {
		throw new Error(
			`no ancestor process named ${adapter.processName} for ${describe(adapter, input)}`,
		);
	}
	const { data: where } = await deps.client.call(routes.resolveCwd, {
		query: { cwd: input.cwd },
	});
	const repo = where?.repo
		? { project: where.repo.project, name: where.repo.name }
		: undefined;
	const { data } = await deps.client.call(routes.registerSession, {
		body: {
			harness: adapter.harness,
			harness_session_id: input.harnessSessionId,
			host: deps.host,
			pid,
			cwd: input.cwd,
			repo,
			branch: repo ? await deps.branch(input.cwd) : undefined,
			...(await rexPane(deps, pid)),
		},
	});
	return data;
}

/** The process names of the harnesses uruk hooks. */
const HARNESS_PROCESSES = ["claude", "codex", "agy"];

/**
 * The Rex pane (`REX_BLOCK`/`REX_SERVER`) of harness process `pid`: none when unset or empty,
 * or when another harness is among its ancestors (a nested child shares its parent's pane).
 */
async function rexPane(
	deps: FlowDeps,
	pid: number,
): Promise<{ rex_block?: string; rex_server?: string }> {
	const block = deps.env.REX_BLOCK;
	if (block === undefined || block === "") return {};
	const ancestry = await deps.ancestry();
	const own = ancestry.findIndex((p) => p.pid === pid);
	const outer = own < 0 ? [] : ancestry.slice(own + 1);
	if (outer.some((p) => HARNESS_PROCESSES.includes(p.name))) return {};
	const server = deps.env.REX_SERVER;
	return {
		rex_block: block,
		...(server === undefined || server === "" ? {} : { rex_server: server }),
	};
}

/** The session (not ended) for this harness session id on this host, or null. */
async function findSession(
	adapter: HarnessAdapter,
	input: HookInput,
	deps: FlowDeps,
): Promise<AgentSession | null> {
	const { data } = await deps.client.call(routes.listSessions, {
		query: { all: "true", host: deps.host },
	});
	return (
		data.find(
			(s) =>
				s.harness === adapter.harness &&
				s.harness_session_id === input.harnessSessionId,
		) ?? null
	);
}

function startLines(session: AgentSession): string[] {
	return [
		`You are uruk agent session ${session.name}.`,
		holding(session.claims),
		...(session.queue === null
			? []
			: [
					`Your queue: ${session.queue}; run uruk queue next when you finish a unit.`,
				]),
		'Setting a ticket in_progress (`uruk ticket update <id> --status in_progress`) claims it; `uruk ticket claim <id>` claims without a status change; `uruk agent ls` shows who holds what; `uruk agent send <ticket|session> "..."` mails a ticket\'s holder or a session.',
	];
}

function holding(claims: readonly HeldTicket[]): string {
	if (claims.length === 0) return "It holds no tickets.";
	return `It holds: ${claims.map((t) => `${t.id} (${t.status}) ${t.title}`).join("; ")}.`;
}

function describe(adapter: HarnessAdapter, input: HookInput): string {
	return `${adapter.harness} session ${input.harnessSessionId}`;
}

/**
 * `git rev-parse --abbrev-ref HEAD`; null on a detached HEAD, and when git
 * fails (a registered repo need not be a git checkout).
 */
export async function gitBranch(cwd: string): Promise<string | null> {
	const out = await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
		cwd,
		timeoutMs: 1000,
	}).catch(() => "HEAD");
	const name = out.trim();
	return name === "HEAD" || name === "" ? null : name;
}

/** `chain` (from session.ts's `ancestors`) with each process's name, from one `ps -p`. */
export async function psAncestry(chain: readonly number[]): Promise<Proc[]> {
	if (chain.length === 0) return [];
	const out = await exec("ps", ["-o", "pid=,comm=", "-p", chain.join(",")], {
		label: "ps",
	});
	const names = new Map<number, string>();
	for (const line of out.split("\n")) {
		const m = /^\s*(\d+)\s+(.+)$/.exec(line);
		if (m?.[1] && m[2]) names.set(Number(m[1]), basename(m[2].trim()));
	}
	return chain.map((pid) => ({ pid, name: names.get(pid) ?? "" }));
}

function basename(comm: string): string {
	return comm.slice(comm.lastIndexOf("/") + 1);
}
