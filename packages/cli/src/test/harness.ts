import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type RunningServer, startServer } from "@uruk/server";
import { afterEach, beforeEach, expect, vi } from "vitest";

const BIN = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

export interface Run {
	code: number;
	stdout: string;
	stderr: string;
}

export interface RunOpts {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	/** Close the read end of the child's stdout right away (a reader like `head` exiting). */
	closeStdout?: boolean;
}

export interface E2e {
	/** Temp dir for project roots; lives as long as the test. */
	dir: string;
	/** This test's server socket, for raw requests. */
	socketPath: string;
	/** Runs the built `uruk` bin against this test's server (cwd defaults to `dir`). */
	run(args: string[], opts?: RunOpts): Promise<Run>;
	/** Runs with `--output json`, expects exit 0 and returns the envelope's `data`. */
	json<T = unknown>(args: string[], opts?: RunOpts): Promise<T>;
	/** Moves the server's clock forward (sessions age without waiting). */
	advance(minutes: number): void;
	/** Stops the server (for "server down" tests). */
	stop(): Promise<void>;
}

/**
 * Per test: a fresh `URUK_HOME` with `startServer` running in-process, and a
 * runner that spawns the compiled bin with that home. Returns a getter.
 */
export function useE2e(): () => E2e {
	// Each step spawns a node process (~0.1-0.3s), so scenarios need more than the 5s default.
	vi.setConfig({ testTimeout: 60_000 });
	let current: E2e | undefined;
	let server: RunningServer | undefined;
	let root = "";
	let clockSkew: (minutes: number) => void = () => {};
	beforeEach(async () => {
		assertBuilt();
		root = realpathSync(mkdtempSync(join(tmpdir(), "uruk-cli-")));
		const home = join(root, "home");
		const dir = join(root, "work");
		mkdirSync(dir);
		let skewMs = 0;
		clockSkew = (minutes) => {
			skewMs += minutes * 60_000;
		};
		server = await startServer(loadConfig({ URUK_HOME: home }), {
			handleSignals: false,
			clock: () => new Date(Date.now() + skewMs),
		});
		const run: E2e["run"] = (args, opts = {}) =>
			spawnBin(args, {
				...opts,
				cwd: opts.cwd ?? dir,
				env: { URUK_HOME: home, ...opts.env },
			});
		current = {
			dir,
			socketPath: server.socketPath,
			run,
			async json(args, opts) {
				const res = await run(["--output", "json", ...args], opts);
				expect(res.stderr, `uruk ${args.join(" ")}`).toBe("");
				expect(res.code).toBe(0);
				return (JSON.parse(res.stdout) as { data: never }).data;
			},
			advance: (minutes) => clockSkew(minutes),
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
		if (!current) throw new Error("useE2e: no test is running");
		return current;
	};
}

export function spawnBin(
	args: string[],
	opts: RunOpts & { cwd: string; env: NodeJS.ProcessEnv },
): Promise<Run> {
	const {
		OUTPUT_FORMAT: _format,
		URUK_TIMEOUT_MS: _timeout,
		...inherited
	} = process.env;
	return spawnProgram(process.execPath, [BIN, ...args], {
		cwd: opts.cwd,
		env: { ...inherited, ...opts.env },
		closeStdout: opts.closeStdout,
	});
}

/** Runs any program to completion, collecting its output. `env` is the whole environment. */
export function spawnProgram(
	program: string,
	args: string[],
	opts: {
		cwd?: string;
		env: NodeJS.ProcessEnv;
		closeStdout?: boolean | undefined;
		/** Called with each stdout chunk as it arrives. */
		onStdout?: (chunk: Buffer) => void;
	},
): Promise<Run> {
	return new Promise((resolve, reject) => {
		const child = spawn(program, args, { cwd: opts.cwd, env: opts.env });
		let stdout = "";
		let stderr = "";
		if (opts.closeStdout) child.stdout.destroy();
		else
			child.stdout.on("data", (chunk: Buffer) => {
				opts.onStdout?.(chunk);
				stdout += chunk;
			});
		child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
		child.on("error", reject);
		child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
	});
}

/** The e2e tests spawn `dist/main.js`, which `pnpm check` builds (tsc -b) before testing. */
function assertBuilt(): void {
	if (!existsSync(BIN)) {
		throw new Error(`${BIN} is missing; run \`pnpm typecheck\` (tsc -b) first`);
	}
}
