import { loadConfig, startServer } from "@uruk/server";
import type { Command } from "commander";

export function registerServer(program: Command): void {
	program
		.command("server")
		.description("Run uruk-server in the foreground (Ctrl-C stops it)")
		.action(async () => {
			const server = await startServer(loadConfig());
			process.stderr.write(`uruk-server listening on ${server.socketPath}\n`);
		});
}
