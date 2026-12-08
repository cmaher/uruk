import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";

/** `packages/core/migrations`, resolved from both `src/` and `dist/`. */
export const MIGRATIONS_DIR = fileURLToPath(
	new URL("../migrations/", import.meta.url),
);

const MIGRATION_FILE = /^(\d{3})_[a-z0-9_]+\.sql$/;

interface Migration {
	version: number;
	file: string;
}

/** Lists `NNN_name.sql` files, requiring versions to run 1..N without gaps or duplicates. */
function listMigrations(dir: string): Migration[] {
	const migrations = readdirSync(dir)
		.filter((file) => file.endsWith(".sql"))
		.map((file) => {
			const match = MIGRATION_FILE.exec(file);
			if (match?.[1] === undefined) {
				throw new UrukError(
					"internal",
					`bad migration file name: ${file} (expected NNN_name.sql)`,
				);
			}
			return { version: Number(match[1]), file };
		})
		.sort((a, b) => a.version - b.version);
	migrations.forEach((migration, index) => {
		if (migration.version !== index + 1) {
			throw new UrukError(
				"internal",
				`migration ${migration.file} out of sequence: expected version ${index + 1}`,
			);
		}
	});
	return migrations;
}

/**
 * Applies pending migrations in order, each in its own transaction together with
 * the `PRAGMA user_version` bump, so a failed migration leaves no partial state.
 * Returns the number of migrations applied.
 */
export function migrate(db: Db, dir: string = MIGRATIONS_DIR): number {
	const migrations = listMigrations(dir);
	const current = db.pragma("user_version", { simple: true }) as number;
	if (current > migrations.length) {
		throw new UrukError(
			"internal",
			`database schema version ${current} is newer than the latest migration ${migrations.length}`,
		);
	}
	const pending = migrations.slice(current);
	for (const migration of pending) {
		const sql = readFileSync(join(dir, migration.file), "utf8");
		db.transaction(() => {
			db.exec(sql);
			db.pragma(`user_version = ${migration.version}`);
		})();
	}
	return pending.length;
}
