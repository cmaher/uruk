#!/usr/bin/env node
import { DreamError } from "@uruk/dream";
import { Command, CommanderError, Option } from "commander";
import { Client, DEFAULT_TIMEOUT_MS } from "./client.js";
import { registerAgent } from "./commands/agent.js";
import { registerBrain } from "./commands/brain/index.js";
import { registerDream } from "./commands/dream.js";
import { registerFeature } from "./commands/feature.js";
import { registerIdea } from "./commands/idea.js";
import { registerImport } from "./commands/import.js";
import { registerProject } from "./commands/project.js";
import { registerQueue } from "./commands/queue.js";
import { registerRepo } from "./commands/repo.js";
import { registerRoadmap } from "./commands/roadmap.js";
import { registerServer } from "./commands/server.js";
import { registerTicket } from "./commands/ticket/index.js";
import { registerView } from "./commands/view.js";
import { registerWeb } from "./commands/web.js";
import type { Ctx } from "./context.js";
import { describe, describeTarget } from "./describe.js";
import {
	EXIT,
	FailedError,
	ServerError,
	UnreachableError,
	UsageError,
} from "./errors.js";
import { hookArgv, readStdin, runHookArgs, urukHome } from "./hooks/index.js";
import { nonEmpty } from "./options.js";
import { exitQuietlyOnEpipe, OUTPUT_FORMATS, outputFormat } from "./output.js";
import { isLocalOnly, resolveTarget, type Target } from "./remote.js";
import { HttpTransport, SocketTransport } from "./transport.js";

function buildProgram(ctx: Ctx): Command {
	const program = new Command("uruk")
		.description("uruk ticket engine CLI")
		.addOption(
			new Option(
				"--output <format>",
				"output format (env OUTPUT_FORMAT, default text)",
			).choices(OUTPUT_FORMATS),
		)
		.option("--describe", "print the command's args and options as JSON")
		.configureHelp({ showGlobalOptions: true })
		.exitOverride((err) => {
			throw err;
		});
	// Decide the format before any request, so a bad OUTPUT_FORMAT fails first.
	program.hook("preAction", () => {
		const format = outputFormat(program.opts<{ output?: string }>().output);
		ctx.format = () => format;
	});
	program.hook("preAction", (_program, action) => {
		const path = commandPath(action);
		if (isLocalOnly(path) && ctx.target().kind === "remote") {
			throw new UsageError(
				`\`uruk ${path}\` works on this machine's files and is not available in remote mode (URUK_URL or [remote] in config.toml is set)`,
			);
		}
	});
	registerServer(program, ctx);
	registerProject(program, ctx);
	registerRepo(program, ctx);
	registerBrain(program, ctx);
	registerDream(program, ctx);
	registerTicket(program, ctx);
	registerAgent(program, ctx);
	registerFeature(program, ctx);
	registerRoadmap(program, ctx);
	registerIdea(program, ctx);
	registerImport(program, ctx);
	registerQueue(program, ctx);
	registerView(program, ctx);
	registerWeb(program, ctx);
	requireNonEmptyArgs(program);
	return program;
}

/** Positional arguments may not be empty strings unless they declare their own parser. */
function requireNonEmptyArgs(cmd: Command): void {
	for (const arg of cmd.registeredArguments) {
		if (arg.parseArg) continue;
		if (arg.variadic) {
			arg.argParser((value: string, previous: string[] | undefined) => [
				...(previous ?? []),
				nonEmpty(value),
			]);
		} else arg.argParser(nonEmpty);
	}
	for (const sub of cmd.commands) requireNonEmptyArgs(sub);
}

/** `brain sync` for the action command `sync` under `brain`. */
function commandPath(cmd: Command): string {
	const names: string[] = [];
	for (let c: Command | null = cmd; c?.parent; c = c.parent) {
		names.unshift(c.name());
	}
	return names.join(" ");
}

/** Created on first use so `--help`/`--describe` never read config. */
function lazy<T>(make: () => T): () => T {
	let value: { v: T } | undefined;
	return () => {
		value ??= { v: make() };
		return value.v;
	};
}

/** A bad config.toml throws a plain Error: reported as a setup error (exit 2). */
function clientFor(target: Target): Client {
	const timeout = timeoutMs(process.env.URUK_TIMEOUT_MS);
	return target.kind === "local"
		? new Client(new SocketTransport(target.config.socketPath), timeout)
		: new Client(new HttpTransport(target.remote.url), timeout);
}

function timeoutMs(value: string | undefined): number {
	if (!value) return DEFAULT_TIMEOUT_MS;
	if (!/^\d+$/.test(value) || Number(value) === 0) {
		throw new UsageError(
			`invalid URUK_TIMEOUT_MS '${value}' (expected a positive integer)`,
		);
	}
	return Number(value);
}

async function main(argv: readonly string[]): Promise<number> {
	exitQuietlyOnEpipe();
	const target = lazy(() => resolveTarget());
	const client = lazy(() => clientFor(target()));
	const ctx: Ctx = {
		get client() {
			return client();
		},
		target,
		format: () => "text",
		cwd: process.cwd(),
	};
	// A hook must never fail its harness (Claude Code reads exit 2 as "block"):
	// it bypasses commander, so bad args or OUTPUT_FORMAT are logged, not errors.
	const hookArgs = hookArgv(argv);
	if (hookArgs) {
		process.stdout.write(
			await runHookArgs(hookArgs, {
				client: () => ctx.client,
				stdin: readStdin,
				home: urukHome(),
			}),
		);
		return EXIT.ok;
	}
	try {
		const program = buildProgram(ctx);
		if (argv.includes("--describe")) {
			const schema = describe(describeTarget(program, argv));
			process.stdout.write(`${JSON.stringify(schema, null, 2)}\n`);
			return EXIT.ok;
		}
		await program.parseAsync(argv, { from: "user" });
		return EXIT.ok;
	} catch (err) {
		return report(err);
	}
}

function report(err: unknown): number {
	if (err instanceof CommanderError) {
		// commander already printed the message (or the help).
		return err.exitCode === 0 ? EXIT.ok : EXIT.usage;
	}
	if (err instanceof ServerError) {
		process.stderr.write(`error[${err.code}]: ${err.message}\n`);
		return EXIT.server;
	}
	process.stderr.write(
		`error: ${err instanceof Error ? err.message : String(err)}\n`,
	);
	// A dream failure (bad DREAM.md, git or I/O) exits 1, as `ur dream` does.
	if (err instanceof FailedError || err instanceof DreamError)
		return EXIT.server;
	// Anything not from the server or the socket is a local usage/setup problem.
	return err instanceof UnreachableError ? EXIT.unreachable : EXIT.usage;
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(err: unknown) => {
		process.exitCode = report(err);
	},
);
