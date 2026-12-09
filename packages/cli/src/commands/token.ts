import { randomBytes } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { readToken } from "@uruk/server/token";
import type { Command } from "commander";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { emitLocal } from "../output.js";
import { localConfig } from "../remote.js";

export function registerToken(program: Command, ctx: Ctx): void {
	const token = program
		.command("token")
		.description("The token for the web UI and remote API (TCP listener)");

	token
		.command("show")
		.description("Print the token")
		.action(() => {
			const value = currentToken(localConfig(ctx.target(), "token").tokenPath);
			emitLocal(ctx.format(), { token: value }, (d) => d.token);
		});

	token
		.command("rotate")
		.description(
			"Replace the token; web sessions and remote clients using the old one stop working at once",
		)
		.action(() => {
			const path = localConfig(ctx.target(), "token").tokenPath;
			rotateToken(path);
			emitLocal(
				ctx.format(),
				{ rotated: true },
				() =>
					`Rotated ${path}; get a new login link with \`uruk web\` and update remote clients' tokens`,
			);
		});
}

/** The token file's value; a missing file means the server has not created it yet. */
export function currentToken(path: string): string {
	try {
		return readToken(path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			throw new UsageError(
				`no token at ${path} yet; restart uruk-server to create it (\`make service-restart\`, or \`uruk server\`)`,
			);
		}
		throw err;
	}
}

/**
 * Writes 32 fresh random bytes (base64url) to a 0600 temp file beside the
 * token and renames it over, so readers see the old or the new token, never
 * a partial one. The server reads the file per request: no restart needed.
 */
function rotateToken(path: string): void {
	const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		writeFileSync(temp, `${randomBytes(32).toString("base64url")}\n`, {
			mode: 0o600,
			flag: "wx",
		});
		renameSync(temp, path);
	} catch (err) {
		rmSync(temp, { force: true });
		throw err;
	}
}
