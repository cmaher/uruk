import Database from "better-sqlite3";

export type Db = Database.Database;

/** Opens (creating if needed) the SQLite DB at `path`; `:memory:` gives a private in-memory DB. */
export function openDatabase(path: string): Db {
	const db = new Database(path);
	db.pragma("journal_mode = WAL");
	db.pragma("foreign_keys = ON");
	db.pragma("busy_timeout = 5000");
	return db;
}
