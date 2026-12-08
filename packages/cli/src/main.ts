#!/usr/bin/env node
import { loadConfig } from "@uruk/server/config";
import { Command, CommanderError, Option } from "commander";
import { Client } from "./client.js";
import { registerFeature } from "./commands/feature.js";
import { registerProject } from "./commands/project.js";
import { registerRepo } from "./commands/repo.js";
import { registerRoadmap } from "./commands/roadmap.js";
import { registerServer } from "./commands/server.js";
import { registerTicket } from "./commands/ticket/index.js";
import type { Ctx } from "./context.js";
import { describe, describeTarget } from "./describe.js";
import { EXIT, ServerError, UnreachableError, UsageError } from "./errors.js";
import { OUTPUT_FORMATS, outputFormat } from "./output.js";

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
		.exitOverride((err) => {
			throw err;
		});
	ctx.format = () => outputFormat(program.opts<{ output?: string }>().output);
	registerServer(program);
	registerProject(program, ctx);
	registerRepo(program, ctx);
	registerTicket(program, ctx);
	registerFeature(program, ctx);
	registerRoadmap(program, ctx);
	return program;
}

async function main(argv: readonly string[]): Promise<number> {
	const ctx: Ctx = {
		client: new Client(loadConfig().socketPath),
		format: () => "text",
		cwd: process.cwd(),
	};
	const program = buildProgram(ctx);
	if (argv.includes("--describe")) {
		const schema = describe(describeTarget(program, argv));
		process.stdout.write(`${JSON.stringify(schema, null, 2)}\n`);
		return EXIT.ok;
	}
	try {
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
	if (err instanceof UnreachableError) {
		process.stderr.write(`error: ${err.message}\n`);
		return EXIT.unreachable;
	}
	if (err instanceof UsageError) {
		process.stderr.write(`error: ${err.message}\n`);
		return EXIT.usage;
	}
	process.stderr.write(
		`error: ${err instanceof Error ? err.message : String(err)}\n`,
	);
	return EXIT.server;
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(err: unknown) => {
		process.exitCode = report(err);
	},
);
