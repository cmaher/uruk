/**
 * `uruk agent hook <harness> <event>`: the harness runs it with its hook JSON
 * on stdin; it registers, heartbeats or ends the agent session and prints
 * what the agent should know in the harness's output format.
 *
 * A hook must never break or block the agent, so any failure (server down,
 * bad JSON, unknown harness or session) prints nothing, exits 0 and appends
 * a timestamped line to `$URUK_HOME/hook.log`: the one sanctioned exception
 * to never swallowing errors.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Client } from "../client.js";
import { ancestors, localHost, psTable } from "../session.js";
import { agy } from "./agy.js";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { type FlowDeps, gitBranch, psAncestry, runEvent } from "./flow.js";
import { type HarnessAdapter, HOOK_EVENTS, type HookEvent } from "./types.js";

export const ADAPTERS: Readonly<Record<string, HarnessAdapter>> = {
	claude,
	codex,
	agy,
};

/** Server calls from a hook give up quickly: SessionEnd budgets are 1-1.5 s. */
export const HOOK_TIMEOUT_MS = 1000;

export interface HookEnv {
	/** Built on first use, so a bad config.toml is a logged failure too. */
	client(): Client;
	stdin(): Promise<string>;
	/** `$URUK_HOME`, else `~/.uruk`; where hook.log goes. */
	home: string;
	deps?: Partial<Omit<FlowDeps, "client" | "warn">>;
}

/** Runs the hook; returns the stdout to print ("" on any failure, which is logged). */
export async function runHook(
	harness: string,
	event: string,
	env: HookEnv,
): Promise<string> {
	try {
		const adapter = ADAPTERS[harness];
		if (!adapter) throw new Error(`unknown harness ${harness}`);
		if (!isHookEvent(event)) throw new Error(`unknown hook event ${event}`);
		const input = adapter.parse(JSON.parse(await env.stdin()));
		const lines = await runEvent(adapter, event, input, {
			client: env.client().withTimeout(HOOK_TIMEOUT_MS),
			host: env.deps?.host ?? localHost(),
			ancestry:
				env.deps?.ancestry ??
				(async () => psAncestry(ancestors(process.pid, await psTable()))),
			branch: env.deps?.branch ?? gitBranch,
			env: env.deps?.env ?? process.env,
			warn: (err) => logFailure(env.home, `${harness} ${event}`, err),
		});
		return adapter.render(input, lines);
	} catch (err) {
		logFailure(env.home, `${harness} ${event}`, err);
		return "";
	}
}

/**
 * The arguments after `agent hook` when argv runs a hook (any `--output`
 * dropped: hooks print the harness's format), else null. `--help` and
 * `--describe` go to commander.
 */
export function hookArgv(argv: readonly string[]): string[] | null {
	if (argv.some((a) => ["--help", "-h", "--describe"].includes(a))) return null;
	const args: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] as string;
		if (arg === "--output") i++;
		else if (!arg.startsWith("--output=")) args.push(arg);
	}
	return args[0] === "agent" && args[1] === "hook" ? args.slice(2) : null;
}

/** `runHook` for `agent hook <harness> <event>`; any other argument count is a logged failure. */
export async function runHookArgs(
	args: readonly string[],
	env: HookEnv,
): Promise<string> {
	const [harness = "", event = ""] = args;
	if (args.length !== 2) {
		logFailure(
			env.home,
			`agent hook ${args.join(" ")}`.trim(),
			new Error("expected `agent hook <harness> <event>`"),
		);
		return "";
	}
	return runHook(harness, event, env);
}

export function hookLogPath(home: string): string {
	return join(home, "hook.log");
}

/** The uruk home as the server config resolves it, without reading config.toml. */
export function urukHome(env: NodeJS.ProcessEnv = process.env): string {
	return resolve(env.URUK_HOME || join(homedir(), ".uruk"));
}

/** Reads all of stdin. */
export async function readStdin(): Promise<string> {
	let text = "";
	for await (const chunk of process.stdin) text += chunk;
	return text;
}

function isHookEvent(value: string): value is HookEvent {
	return (HOOK_EVENTS as readonly string[]).includes(value);
}

/** Appends one line; a log that cannot be written is the end of the line (stay silent). */
function logFailure(home: string, what: string, err: unknown): void {
	const message = (err instanceof Error ? err.message : String(err))
		.replace(/\s+/g, " ")
		.trim();
	try {
		mkdirSync(home, { recursive: true });
		appendFileSync(
			hookLogPath(home),
			`${new Date().toISOString()} ${what}: ${message}\n`,
		);
	} catch {
		// Nowhere left to report it, and the hook must not fail the agent.
	}
}
