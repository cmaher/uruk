# @uruk/core

DB open + migrations, domain managers and all business rules. No HTTP.

- `openDatabase(path)` opens SQLite via better-sqlite3 with WAL, `foreign_keys=ON`, `busy_timeout=5000`.
- Migrations are `migrations/NNN_name.sql`, applied in order inside one transaction each, tracked by `PRAGMA user_version`. Never edit a migration after it merges.
- Throw `UrukError(code, message)` for every domain failure; never throw bare strings.
- Enum unions (ticket type/status, plan status, priority) live in `src/model.ts`; use them instead of string literals.
- Tests use `testDb()` from `src/testing.ts` (a migrated `:memory:` DB).
