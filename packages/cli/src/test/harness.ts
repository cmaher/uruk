import { execFile } from "node:child_process";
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

export interface E2e {
	/** Temp dir for project roots; lives as long as the test. */
	dir: string;
	/** Runs the built `uruk` bin against this test's server (cwd defaults to `dir`). */
	run(
		args: string[],
		opts?: { cwd?: string; env?: NodeJS.ProcessEnv },
	): Promise<Run>;
	/** Runs with `--output json`, expects exit 0 and returns the envelope's `data`. */
	json<T = unknown>(args: string[], opts?: { cwd?: string }): Promise<T>;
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
	beforeEach(async () => {
		assertBuilt();
		root = realpathSync(mkdtempSync(join(tmpdir(), "uruk-cli-")));
		const home = join(root, "home");
		const dir = join(root, "work");
		mkdirSync(dir);
		server = await startServer(loadConfig({ URUK_HOME: home }), {
			handleSignals: false,
		});
		const run: E2e["run"] = (args, opts = {}) =>
			spawnBin(args, opts.cwd ?? dir, { URUK_HOME: home, ...opts.env });
		current = {
			dir,
			run,
			async json(args, opts) {
				const res = await run(["--output", "json", ...args], opts);
				expect(res.stderr, `uruk ${args.join(" ")}`).toBe("");
				expect(res.code).toBe(0);
				return (JSON.parse(res.stdout) as { data: never }).data;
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
		if (!current) throw new Error("useE2e: no test is running");
		return current;
	};
}

function spawnBin(
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): Promise<Run> {
	const { OUTPUT_FORMAT: _, ...inherited } = process.env;
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[BIN, ...args],
			{ cwd, env: { ...inherited, ...env } },
			(err, stdout, stderr) => {
				const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
				resolve({ code, stdout, stderr });
			},
		);
	});
}

/** The e2e tests spawn `dist/main.js`, which `pnpm check` builds (tsc -b) before testing. */
function assertBuilt(): void {
	if (!existsSync(BIN)) {
		throw new Error(`${BIN} is missing; run \`pnpm typecheck\` (tsc -b) first`);
	}
}
