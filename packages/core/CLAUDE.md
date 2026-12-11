# @uruk/core

DB open + migrations, domain managers and all business rules. No HTTP.

- `openDatabase(path)` opens SQLite via better-sqlite3 with WAL, `foreign_keys=ON`, `busy_timeout=5000`.
- Migrations are `migrations/NNN_name.sql`, applied in order inside one transaction each, tracked by `PRAGMA user_version`. Never edit a migration after it merges.
- The runner turns `foreign_keys` OFF around each migration (so table rebuilds — create new, copy, drop old, rename — don't cascade-delete child rows) and runs `PRAGMA foreign_key_check` before commit; any violation rolls the migration back. Migration files must never contain `PRAGMA foreign_keys` (the runner rejects them).
- Throw `UrukError(code, message)` for every domain failure; never throw bare strings.
- Enum unions (ticket type/status, plan status, priority) live in `src/model.ts`; use them instead of string literals.
- Test helpers live in `src/testing.ts`: `testDb()` (a migrated `:memory:` DB), `testManagers()` (every manager over one), `errorCode(fn)` (the `UrukError` code thrown), `writeFile(dir, rel, text, mtime?)` and `tempBrain(cleanup, files)` (a temp brain directory the caller's afterEach removes).
- Brain links (`brain-links.ts`): reindex rebuilds `brain_link` per brain (markdown links from one section, `shared` or `projects/<key>`, into another; a surviving link keeps its `created_at`). `BrainLinkManager.candidates` adds ticket edges/parents across the brain's projects and duplicate titles (normalized-title equality, two words or more, index files excluded). `DreamRunManager` records `uruk dream start` runs; dream itself never runs in the server.
- Agents (`agents/`): `AgentSessionManager` registers harness sessions (`<harness>@<host>#<id>`; stale after `STALE_AFTER_MS` without a heartbeat; ended or unseen for a day pruned on register, their claims released with an activity). `ClaimManager` holds one session per ticket (`ticket_claim`) on internal IDs; `TicketManager.claim`/`release` and `update({status, sessionId})` (in_progress claims; closed, and a move back to open, release; in_review keeps; `release` reports whether anything was held) are the ref-based entry points. Every claim change writes a ticket activity. Managers that need time take a `Clock` (`createManagers(db, clock)`; tests use `testClock()`).
