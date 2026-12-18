import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";

export function registerServer(program: Command, ctx: Ctx): void {
	program
		.command("server")
		.description("Run uruk-server in the foreground (Ctrl-C stops it)")
		.option("--local", "start it even though remote mode is configured")
		.action(async (opts: { local?: true }) => {
			if (!opts.local && ctx.target().kind === "remote") {
				throw new UsageError(
					"remote mode is configured (URUK_URL or [remote] in config.toml), so this CLI talks to another server; pass --local to start a local uruk-server anyway",
				);
			}
			// Loaded on demand: the server stack (core, SQLite, hono) is slow to import.
			const { loadConfig, startServer } = await import("@uruk/server");
			const server = await startServer(loadConfig());
			process.stderr.write(`uruk-server listening on ${server.socketPath}\n`);
		});
}
