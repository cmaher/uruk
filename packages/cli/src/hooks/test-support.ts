/** Test helpers for the hook adapters: a server on a temp URUK_HOME and fixture stdin. */
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routes } from "@uruk/contract";
import { loadConfig, type RunningServer, startServer } from "@uruk/server";
import { afterEach, beforeEach } from "vitest";
import { Client } from "../client.js";
import { SocketTransport } from "../transport.js";
import { type HookEnv, runHook } from "./index.js";

/** The harness process the fake ancestry reports, nearest-first after a shell. */
export const HARNESS_PID = 4242;

export interface HookTest {
	home: string;
	/** A project root registered as project `gs` with repo `app` at its root. */
	work: string;
	client: Client;
	/** Runs the hook with `fixture` as stdin (its `/work` paths become `work`). */
	hook(harness: string, event: string, fixture: string): Promise<string>;
	stop(): Promise<void>;
	/** The processes above the harness (outermost last); a nested harness among them is a child. */
	outer: { pid: number; name: string }[];
	/** The harness process's environment the hooks see (empty: not in Rex). */
	env: NodeJS.ProcessEnv;
	/** Moves the fake harness process to `pid` (a resumed conversation). */
	setHarnessPid(pid: number): void;
}

/** Per test: a fresh home with a running server, a registered project and repo. */
export function useHookTest(processName: string): () => HookTest {
	let current: HookTest | undefined;
	let server: RunningServer | undefined;
	let root = "";
	beforeEach(async () => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "uruk-hook-")));
		const home = join(root, "home");
		const work = join(root, "work");
		mkdirSync(work);
		server = await startServer(loadConfig({ URUK_HOME: home }), {
			handleSignals: false,
		});
		const client = new Client(new SocketTransport(server.socketPath));
		await client.call(routes.createProject, {
			body: { key: "gs", root_dir: work },
		});
		await client.call(routes.createRepo, {
			params: { key: "gs" },
			body: { name: "app", path: "." },
		});
		let harnessPid = HARNESS_PID;
		const harnessEnv: NodeJS.ProcessEnv = {};
		const outer = [{ pid: 1000, name: "login" }];
		const env = (fixture: string): HookEnv => ({
			client: () => client,
			stdin: async () => fixtureText(fixture, work),
			home,
			deps: {
				host: "laptop",
				ancestry: async () => [
					{ pid: 100, name: "zsh" },
					{ pid: harnessPid, name: processName },
					...outer,
				],
				branch: async () => "main",
				env: harnessEnv,
			},
		});
		current = {
			home,
			work,
			client,
			env: harnessEnv,
			outer,
			hook: (harness, event, fixture) => runHook(harness, event, env(fixture)),
			setHarnessPid(pid) {
				harnessPid = pid;
			},
			async stop() {
				await server?.close();
				server = undefined;
			},
		};
	});
	afterEach(async () => {
		await server?.close();
		rmSync(root, { recursive: true, force: true });
	});
	return () => {
		if (!current) throw new Error("useHookTest: no test is running");
		return current;
	};
}

/** A recorded stdin fixture, with its `/work` paths pointed at `work`. */
export function fixtureText(name: string, work = "/work"): string {
	const text = readFileSync(
		new URL(`./fixtures/${name}.json`, import.meta.url),
		"utf8",
	);
	return text.replaceAll('"/work', `"${work}`);
}
