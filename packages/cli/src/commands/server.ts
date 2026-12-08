import type { Command } from "commander";

export function registerServer(program: Command): void {
	program
		.command("server")
		.description("Run uruk-server in the foreground (Ctrl-C stops it)")
		.action(async () => {
			// Loaded on demand: the server stack (core, SQLite, hono) is slow to import.
			const { loadConfig, startServer } = await import("@uruk/server");
			const server = await startServer(loadConfig());
			process.stderr.write(`uruk-server listening on ${server.socketPath}\n`);
		});
}
