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
