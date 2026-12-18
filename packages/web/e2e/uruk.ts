import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test as base } from "@playwright/test";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
/** The workspace build, never the installed `uruk`. */
const CLI = join(ROOT, "packages/cli/dist/main.js");
const WEB_INDEX = join(ROOT, "packages/web/dist/index.html");
const START_TIMEOUT_MS = 20_000;

/** A uruk-server on a temp `URUK_HOME` with an ephemeral `http_port`. */
export interface Uruk {
	/** `http://127.0.0.1:<port>` */
	origin: string;
	/** Runs the workspace `uruk` CLI against this server; rejects on a non-zero exit. */
	cli(args: string[]): Promise<string>;
	/** `cli` with `--output json`, unwrapped from its `{data}` envelope. */
	cliJson<T>(args: string[]): Promise<T>;
	/** Stops the server and starts it again on the same home and port. */
	restart(): Promise<void>;
	/** Stops the server (SIGTERM, then SIGKILL) and removes the home. */
	stop(): Promise<void>;
}

export async function startUruk(): Promise<Uruk> {
	for (const [path, hint] of [
		[CLI, "run `pnpm typecheck` (tsc -b)"],
		[WEB_INDEX, "run `pnpm --filter @uruk/web build`"],
	] as const) {
		if (!existsSync(path)) throw new Error(`${path} is missing; ${hint}`);
	}
	const home = realpathSync(mkdtempSync(join(tmpdir(), "uruk-e2e-")));
	const port = await freePort();
	writeFileSync(join(home, "config.toml"), `http_port = ${port}\n`);
	// `uruk web` looks up the tailnet link; never let it reach the real tailscale.
	const tailscale = join(home, "tailscale");
	writeFileSync(tailscale, "#!/bin/sh\necho null\n");
	chmodSync(tailscale, 0o755);
	const env = cleanEnv({ URUK_HOME: home, TAILSCALE: tailscale });

	let server: ChildProcess;
	let log = "";
	const spawnServer = () => {
		server = spawn(process.execPath, [CLI, "server"], {
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		server.stdout?.on("data", (c: Buffer) => (log += c));
		server.stderr?.on("data", (c: Buffer) => (log += c));
	};
	spawnServer();
	const killOnExit = () => server.kill("SIGKILL");
	process.once("exit", killOnExit);

	const stop = async () => {
		process.off("exit", killOnExit);
		await terminate(server);
		rmSync(home, { recursive: true, force: true });
	};
	const cli = async (args: string[]) => {
		try {
			return (await run(process.execPath, [CLI, ...args], { env })).stdout;
		} catch (err) {
			const { stderr = "", message } = err as {
				stderr?: string;
				message: string;
			};
			throw new Error(`uruk ${args.join(" ")} failed: ${stderr || message}`);
		}
	};
	const origin = `http://127.0.0.1:${port}`;
	const ready = async () => {
		try {
			await waitForServer(origin, server, () => log);
		} catch (err) {
			await stop();
			throw err;
		}
	};
	await ready();
	const restart = async () => {
		await terminate(server);
		spawnServer();
		await ready();
	};
	const cliJson = async <T>(args: string[]): Promise<T> =>
		(JSON.parse(await cli(["--output", "json", ...args])) as { data: T }).data;
	return { origin, cli, cliJson, restart, stop };
}

/** Playwright's `test` with `uruk`: a fresh server per test, stopped after it. */
export const test = base.extend<{ uruk: Uruk }>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures must destructure.
	uruk: async ({}, use) => {
		const uruk = await startUruk();
		try {
			await use(uruk);
		} finally {
			await uruk.stop();
		}
	},
});

/** Polls `/api/health` until it answers 200 (bounded). */
async function waitForServer(
	origin: string,
	server: ChildProcess,
	log: () => string,
): Promise<void> {
	const deadline = Date.now() + START_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (server.exitCode !== null) {
			throw new Error(`uruk-server exited (${server.exitCode}):\n${log()}`);
		}
		const ok = await fetch(`${origin}/api/health`).then(
			(res) => res.ok,
			() => false,
		);
		if (ok) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(
		`uruk-server did not answer on ${origin} within ${START_TIMEOUT_MS / 1000}s:\n${log()}`,
	);
}

function terminate(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
		child.once("exit", () => {
			clearTimeout(force);
			resolve();
		});
		child.kill("SIGTERM");
	});
}

/** A port the OS just handed out; the server binds it right after. */
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			const port = typeof address === "object" && address ? address.port : 0;
			probe.close(() => resolve(port));
		});
	});
}

/** The parent's env minus anything that would point the CLI elsewhere. */
function cleanEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const {
		URUK_URL: _url,
		OUTPUT_FORMAT: _format,
		URUK_TIMEOUT_MS: _timeout,
		...rest
	} = process.env;
	return { ...rest, ...extra };
}
