import { type Db, openDatabase } from "./db.js";
import { migrate } from "./migrate.js";

/** A fresh, fully migrated in-memory DB for tests. */
export function testDb(): Db {
	const db = openDatabase(":memory:");
	migrate(db);
	return db;
}
