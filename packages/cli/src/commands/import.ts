import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type ImportUrResponse, routes } from "@uruk/contract";
import type { Command } from "commander";
import { Client } from "../client.js";
import type { Ctx } from "../context.js";
import { UsageError } from "../errors.js";
import { emit, table } from "../output.js";

/** A whole ur export can take a while; used unless URUK_TIMEOUT_MS is set. */
export const IMPORT_TIMEOUT_MS = 10 * 60_000;

export function registerImport(program: Command, ctx: Ctx): void {
	program
		.command("import")
		.description("Import tickets from other trackers")
		.command("ur")
		.description(
			"Import a `ur ticket export` JSONL file; ur IDs keep resolving as aliases",
		)
		.argument("<file>", "export file (from `ur ticket export <file>`)")
		.action(async (file: string) => {
			const text = await readExport(resolve(ctx.cwd, file));
			const base = ctx.client;
			const client = process.env.URUK_TIMEOUT_MS
				? base
				: new Client(base.socketPath, IMPORT_TIMEOUT_MS);
			const reply = await client.call(routes.importUr, { body: text });
			emit(ctx.format(), reply, formatCounts);
		});
}

async function readExport(path: string): Promise<string> {
	try {
		return await readFile(path, "utf8");
	} catch (err) {
		throw new UsageError(
			`cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
		);
	}
}

function formatCounts(counts: ImportUrResponse): string {
	const rows = (outcome: string, byKind: Record<string, number>) =>
		Object.entries(byKind).map(([kind, n]) => [outcome, kind, String(n)]);
	return table(
		["OUTCOME", "KIND", "COUNT"],
		[...rows("imported", counts.imported), ...rows("skipped", counts.skipped)],
	);
}
