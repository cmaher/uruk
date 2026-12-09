#!/usr/bin/env node
import { loadConfig } from "@uruk/server/config";
import { Command, CommanderError, Option } from "commander";
import { Client, DEFAULT_TIMEOUT_MS } from "./client.js";
import { registerBrain } from "./commands/brain/index.js";
import { registerDream } from "./commands/dream.js";
import { registerFeature } from "./commands/feature.js";
import { registerImport } from "./commands/import.js";
import { registerProject } from "./commands/project.js";
import { registerRepo } from "./commands/repo.js";
import { registerRoadmap } from "./commands/roadmap.js";
import { registerServer } from "./commands/server.js";
import { registerTicket } from "./commands/ticket/index.js";
import type { Ctx } from "./context.js";
import { describe, describeTarget } from "./describe.js";
import {
	EXIT,
	FailedError,
	ServerError,
	UnreachableError,
	UsageError,
} from "./errors.js";
import { nonEmpty } from "./options.js";
import { exitQuietlyOnEpipe, OUTPUT_FORMATS, outputFormat } from "./output.js";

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
	registerServer(program);
	registerProject(program, ctx);
	registerRepo(program, ctx);
	registerBrain(program, ctx);
	registerDream(program, ctx);
	registerTicket(program, ctx);
	registerFeature(program, ctx);
	registerRoadmap(program, ctx);
	registerImport(program, ctx);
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

/** The socket client, created on first use so `--help`/`--describe` never read config. */
function lazyClient(): () => Client {
	let client: Client | undefined;
	return () => {
		if (client) return client;
		// A bad config.toml throws a plain Error: reported as a setup error (exit 2).
		client = new Client(
			loadConfig().socketPath,
			timeoutMs(process.env.URUK_TIMEOUT_MS),
		);
		return client;
	};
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
	const client = lazyClient();
	const ctx: Ctx = {
		get client() {
			return client();
		},
		format: () => "text",
		cwd: process.cwd(),
	};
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
	if (err instanceof FailedError) return EXIT.server;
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
