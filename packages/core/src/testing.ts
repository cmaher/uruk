import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Db, openDatabase } from "./db.js";
import { UrukError } from "./errors.js";
import { createManagers, type Managers } from "./managers.js";
import { migrate } from "./migrate.js";

/** A fresh, fully migrated in-memory DB for tests. */
export function testDb(): Db {
	const db = openDatabase(":memory:");
	migrate(db);
	return db;
}

/** Every manager over a fresh test DB, plus the DB itself. */
export function testManagers(): Managers & { db: Db } {
	const db = testDb();
	return { db, ...createManagers(db) };
}

/** The `UrukError` code `fn` throws; fails when it throws nothing or something else. */
export function errorCode(fn: () => unknown): string {
	try {
		fn();
	} catch (err) {
		if (err instanceof UrukError) return err.code;
		throw err;
	}
	throw new Error("expected an UrukError");
}

/** Writes `text` to `dir/rel`, creating parent directories; `mtimeSec` sets its mtime. */
export function writeFile(
	dir: string,
	rel: string,
	text: string,
	mtimeSec?: number,
): void {
	const path = join(dir, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	if (mtimeSec !== undefined) utimesSync(path, mtimeSec, mtimeSec);
}

/**
 * A fresh temp directory (real path) holding `files`; it is pushed onto
 * `cleanup` for the caller's afterEach to remove.
 */
export function tempBrain(
	cleanup: string[],
	files: Record<string, string>,
): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "uruk-brain-")));
	cleanup.push(dir);
	for (const [rel, text] of Object.entries(files)) writeFile(dir, rel, text);
	return dir;
}
