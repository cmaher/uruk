# uruk

Ticket engine: a TypeScript redesign of ur that keeps tickets and drops agent orchestration. One `uruk-server` per OS user owns a SQLite DB (`~/.uruk/uruk.db`) and serves HTTP/JSON over a Unix socket and, when `http_port` is set, loopback TCP, where it also serves the web UI; the `uruk` CLI is a thin client.

## Structure

pnpm workspace (`packages/*`):

- `packages/contract/` - zod request/response schemas, error codes, `{data}` / `{error}` envelopes, shared routes. Depends only on zod.
- `packages/core/` - DB open + migrations, domain managers, all business rules. No HTTP. Depends on contract (shared enums and the query language).
- `packages/server/` - Hono app over the socket and loopback TCP: validate with contract, call core, map errors; a credential-free request guard on TCP, live change events, the built web UI.
- `packages/dream/` - the mechanical half of the brain:dream skill (a library; `uruk dream` wires it in).
- `packages/web/` - the browser UI: React + Vite SPA over the `/api` routes.
- `packages/cli/` - `uruk` binary: HTTP client over the socket (or a remote server), plus `uruk server`.
- `tui/` - `urukui`, the Rust terminal UI (standalone cargo crate, not a pnpm package) over the same HTTP API as the CLI: tickets, features, roadmaps.

Each package and `tui/` has its own `CLAUDE.md`.

`skills/` holds hand-written agent skills for using uruk, linked into agent skill directories via dotfiles (see `skills/CLAUDE.md`).

## Code Style

- No authentication, ever: no tokens, logins, cookies, API keys or permission checks on uruk's own API. Exposure is controlled by binding (Unix socket, loopback TCP, tailnet via `tailscale serve`).
- Domain logic lives in `*Manager` classes. Managers take their dependencies (db handle, other managers, config) through the constructor and hold no data; data is passed through method parameters. Never construct sub-managers internally — inject them from above.
- Keep files under about 500 lines and functions small and coherent. Split along natural boundaries, not arbitrary slices.
- Never write TODO stubs or placeholder implementations.
- Never swallow errors. Errors propagate to the caller; core throws `UrukError(code, message)`, the server maps it to the error envelope, the CLI prints it.
- Fixed sets of string values are string-literal unions exported from core (and mirrored in contract); never use bare string literals for them elsewhere.
- Migrations in `packages/core/migrations/` are never edited after they merge; schema changes are new numbered files.

## Development

- Toolchain: Node 24 and pnpm, pinned in `mise.toml`; Rust (edition 2024, any recent toolchain; not pinned in mise) for `tui/`.
- `pnpm check` runs typecheck (`tsc -b`), lint (`biome check`), tests (`vitest run`) and `pnpm audit --audit-level high`. `pnpm lint:fix` applies Biome fixes and formatting.
- **CI is the git pre-push hook** (`hooks/pre-push`, installed by `pnpm install` via `core.hooksPath`), not GitHub Actions. After `pnpm check` it runs `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` and `cargo test --locked` in `tui/`. Never push with `--no-verify`; fix failures, including pre-existing ones.
- Tests live next to sources as `*.test.ts` and run against workspace sources (vitest aliases `@uruk/*` to `packages/*/src`). Never skip tests to make them pass.
- Browser tests and probes always run headless (Playwright `headless: true`, Chrome `--headless=new`); never open a visible browser window.

## Dependencies

- 7-day cooldown: `minimumReleaseAge: 10080` (pnpm-workspace.yaml), `min-release-age=7` (.npmrc). Never disable it.
- Exact pins (`save-exact`), lockfile committed.
- The audit gate fails on high or critical advisories. Fix by updating, else `overrides`, else `auditConfig.ignoreGhsas` with a comment explaining why it cannot reach users.
