# urukui (Terminal UI)

Standalone Rust crate (not a pnpm package; own `Cargo.lock`) building the `urukui` binary: a keyboard-driven terminal UI for uruk tickets, plus features and roadmaps: snappy and deliberately simple. Forked from ur's `crates/urui` and cut down to what uruk has: no flows, workers, notifications, dispatch or other ur concepts. `help.md` (shown in-app on the `~` tab) is the key reference; do not duplicate the keys here. It talks to `uruk-server` over its HTTP API (`remote.rs`, `api.rs`, `client.rs`); query parsing is the server's job, never the TUI's.

## Architecture: TEA (The Elm Architecture)

The application follows the TEA pattern — Model, Update, View — with side effects expressed as commands:

- **Model** (`model.rs`): A single `Model` struct holds all application state. It is owned by the main loop and passed by value to `update`, which returns a new `Model`. Sub-models (`TicketListModel`, `TicketDetailModel`, etc.) hold per-page state. `LoadState<T>` tracks async data lifecycle (NotLoaded → Loading → Loaded/Error).
- **Msg** (`msg.rs`): An enum of every possible event — key presses, data arrivals, navigation, overlay interactions, operation results. All state changes flow through a `Msg`.
- **Update** (`update.rs`): A pure function `update(model, msg) -> (Model, Vec<Cmd>)`. No I/O — all side effects are expressed as returned `Cmd` values.
- **View** (`view.rs`): A pure function `view(&Model, &mut Frame, &TuiContext)` that renders the current model to a ratatui frame. No mutation.
- **Cmd** (`cmd.rs`): An enum of side effects (fetches, subscriptions, ticket operations, editor spawning). The update function never performs effects directly.
- **CmdRunner** (`cmd_runner.rs`): Executes `Cmd` values asynchronously and feeds results back as `Msg` variants through an `mpsc` channel.

### TEA Loop (`main.rs`)

The `tea_loop` function drives the cycle:
1. A crossterm reader thread sends `Msg::KeyPressed` events.
2. A tick timer sends periodic `Msg::Tick` for housekeeping.
3. On each message: call `update(model, msg)` to get a new model and commands.
4. Execute commands via `CmdRunner`; results re-enter as new `Msg` values.
5. Render via `view(&model, frame, &ctx)`. When the page's ticket table holds a different number of rows than its page size, `view` returns a `Msg::TableRows` and the loop sends it (a terminal resize sends `Msg::Resized` to redraw), so tables fill the terminal height.

Editor spawning (`SpawnEditor`, `EditTicket`) breaks out of the TEA loop temporarily — the terminal is restored, `$EDITOR` runs, then the loop resumes with parsed results.

## Module Layout

- `main.rs` — Entry point: terminal setup/teardown, TEA loop
- `startup.rs` — Startup check (unreachable server → message, exit 1) loading views, settings, projects and the cwd's project in parallel, plus the launch directory's saved state; then the initial model, whose first ticket query is the restored state (or the cwd project and first view), so there is no unscoped flash
- `state.rs` — Per-launch-directory list state (project scope, view id, working query) in `$URUK_HOME/urukui-state.json`, local even in remote mode: `restore` checks a saved entry against the current projects and views; `Cmd::SaveState` (sent when a successful answer changes them) holds an exclusive lock on `urukui-state.json.lock` while it re-reads and merges, removes temp files left by dead writers, writes a 0600 temp file and renames it, and copies a corrupt file to `.bak` first; a corrupt file only shows in the banner until something changes
- `editor.rs` — `$EDITOR` hand-off for `SpawnEditor` / `EditTicket` (no network calls)
- `draft.rs` — `Draft`: editor text kept until the server accepts it; a parse error or refusal reopens the action menu on it
- `live.rs` — Live updates: `Msg::Changed` merged over 150 ms, then one refetch of the visible data per window (`reset`/unknown kinds refetch everything); the `theme` setting shared with the web UI (load, pick → `PATCH /api/settings`, `null` to follow the OS, rollback on error)
- `ticket_ops.rs` — Ticket operations: optimistic model change, rollback on error, refetch on success, force-close retry
- `model.rs` — `Model` (all application state), sub-models, `LoadState<T>`
- `update.rs` — Pure update function: `update(Model, Msg) -> (Model, Vec<Cmd>)`
- `view.rs` — Pure view function: renders model to ratatui frame
- `cmd.rs` — `Cmd` enum (side effects) and `FetchCmd` (one variant per server read)
- `cmd_runner.rs` — Executes `Cmd` values, spawns async tasks, sends results as `Msg`; runs the `/api/events` stream (reconnect with backoff 1 s doubling to 30 s, then a `reset`)
- `msg.rs` — `Msg` enum, `NavMsg`, `OverlayMsg`, `DataMsg`, operation request/result enums
- `input.rs` — `InputStack` and `InputHandler` trait (focus stack for key event dispatch)
- `navigation.rs` — `NavigationModel`, `TabId`, `PageId` (tab switching, page stack)
- `context.rs` — `TuiContext` (the theme — read-only rendering context)
- `terminal.rs` — Terminal setup (alternate screen, raw mode) and restore helpers
- `theme.rs` — `Theme` struct with ratatui `Color` fields, built-in theme loading from `build.rs`, `setting_name` (the `theme` setting → a built-in name; `null` or unknown → the default)
- `plan.rs` — What features and roadmaps share: status names, list model, page key map, sibling-aware J/K reordering
- `plan_ops.rs` — Feature and roadmap operations (status, reorder): optimistic change, rollback, refetch
- `overlay_update.rs` — Overlay state update logic (priority picker, goto, view picker, etc.); the text input, settings, status picker and project picker overlays handle their own messages
- `create_ticket.rs` — Editor front matter (title, project, type, priority, parent, feature, branch) to and from `PendingTicket`, and the field diff for edits
- `markdown/` — Markdown-to-ratatui renderer (copied from ur's `ur_markdown` crate)
- `test_support.rs` — Fixtures shared by unit tests (test-only)

### uruk I/O (`lib.rs`)

The library target holds the uruk-server I/O layer, so the binary and `tests/` share it:

- `remote.rs` — `Target` resolution, same rules and messages as `packages/cli/src/remote.ts`: `URUK_URL`, then `[remote] url` in `$URUK_HOME/config.toml`, else the socket
- `api.rs` — serde wire types mirroring `packages/contract` (only fields the TUI reads; enums have an `Unknown` catch-all)
- `client.rs` — `UrukClient` (reqwest over the Unix socket or http(s)): one method per route, `{data}` → `Ok`, error envelope → `ClientError::Api(ApiError)`, the CLI's unreachable messages, `events()` as raw SSE bytes
- `sse.rs` — Incremental SSE parser (the web UI's rules) and `parse_change` (unparsable data counts as `reset`)

### Pages (`pages/`)

Each page implements the `Component` trait and handles a specific view:

- `tickets_list.rs` — Ticket list: saved views, `/` query, paging (`h`/`l`, further pages load on demand), the project scope (the cwd project at startup, `p` picks another or all; sent as an appended ` project:<key>` term unless the query has a `project:`/`-project:` token; the stale-answer guard compares the query as sent)
- `ticket_detail.rs` — Single ticket view: actions on children, reorder (J/K), goto parent/feature/edges
- `ticket_detail_render.rs` — Rendering of the detail page: fields, meta, edges, latest activity, body preview, children
- `ticket_activities.rs` — Full-screen activities viewer with author filtering
- `ticket_body.rs` — Full-screen markdown body viewer with scrolling
- `features_list.rs` / `roadmaps_list.rs` — The Features and Roadmaps tabs: every item in rank order with rollups
- `feature_detail.rs` — A feature: fields, body, its tickets (`feature:<id> status:all`)
- `roadmap_detail.rs` — A roadmap: fields, body, then child roadmaps followed by its features
- `plan_list.rs` — Loading, keys and render helpers shared by the list and detail plan pages; ID columns ask for the width of their longest ID (`id_width`); narrow terminals (about 60 columns) can still cut it
- `queue_list.rs` — The Queue tab: one queue's items in order (`GET /api/queues/:name`), `K`/`J` rank before the previous / after the next item, `d` remove, `a` add by ID (text input), `[`/`]` cycle the queues that have items; changes are not optimistic (call, then refetch)
- `help_page.rs` — Static help (`tui/help.md`, embedded at compile time)

### Components (`components/`)

Reusable rendering components (not navigation pages):

- `header.rs` — Top tab bar with active tab indicator and the live-update status (connecting / live / reconnecting)
- `footer.rs` — Bottom key-info bar showing available commands
- `banner.rs` — Success/error notification banner with auto-dismiss
- `status.rs` — Status message display in the header area
- `table.rs` — Generic table widget with selection, pagination, and column rendering
- `ticket_table.rs` — Ticket-specific table component (reused on list and detail pages); measures the rows that fit and resizes a table's pages (`set_rows`)
- `overlay.rs` — Overlay rendering utilities (centered modal boxes)
- `priority_picker.rs` — Priority selection overlay (0-4)
- `type_menu.rs` — Ticket type selection overlay
- `goto_menu.rs` — Cross-entity navigation overlay
- `force_close_confirm.rs` — Confirmation dialog for force-closing tickets with open children
- `create_action_menu.rs` — Post-editor action menu (create, edit, abandon)
- `text_input.rs` — The one text input overlay: an `InputPurpose` (query, add activity, branch) says its title and what Enter does
- `project_picker.rs` — Type-to-filter project picker over `Model::projects` (loaded at startup, refetched on `project` changes; filtered in memory): the list's scope (`p`, with `All projects` and the cwd project first) and the project of a new ticket whose front matter names none; it handles its own messages
- `view_picker.rs` — Saved-view picker for the ticket list
- `status_picker.rs` — Status picker overlay for features and roadmaps (plan statuses; `S`)
- `scrollable_markdown.rs` — Shared scrolling markdown render, used by the help page and the ticket body page
- `help_overlay.rs` — `?` command list
- `settings_overlay.rs` — Settings overlay: the theme picker ("Follow the OS", then built-in themes in light and dark columns), opened on the current theme; each column scrolls to keep its cursor in view

## Key Conventions

- Terminal setup (alternate screen, raw mode) and teardown happen in `main.rs` to guarantee cleanup even on panic.
- Every server call is async, executed by `CmdRunner` (never inline in `update`), and results arrive as `Msg` variants. Server errors show in the banner as `code: message`.
- Edits apply to the model at once; the `Cmd::TicketOp` carries a `Rollback` that undoes them if the call fails.
- Tabs are Roadmaps (`m`), Features (`f`), Tickets (`t`), Queue (`u`; `q` is back) and Help (`~`), in that order (`TabId::all`); the app starts on Tickets; `J`/`K` reorder only among siblings (a roadmap's children, a feature within its roadmap, a ticket's children).
- Live updates: the `/api/events` stream is dropped and reconnected after 60 s of silence (`STREAM_IDLE_TIMEOUT` in `cmd_runner.rs`), and a `reset` refetches everything.
- Feature and roadmap IDs are opaque strings the server resolves (`mcraft-F1`, general `F-93`, or a retired ID); never parse them. `Feature`/`Roadmap` carry `project` (`None` = general).
- Theme colors are generated at compile time from `themes/themes.css` via `build.rs` (oklch to sRGB conversion).
- There is no config file: key bindings are built in; the theme is the web UI's `theme` setting (`/api/settings`), loaded at startup, followed live, and saved from the settings overlay.

## Footer Command Ordering

Footer commands returned by `footer_commands()` must follow a consistent ordering for the left side (`common: false`):

1. **Capital-letter shortcuts** (Shift+key) in alphabetical order (B, C, E, O, P, T, X, ...)
2. **Lowercase-letter shortcuts** in alphabetical order (a, d, f, ...)
3. **Space** (always before other non-letter keys)
4. **Non-letter keys** (Enter, `*`, etc.)

The right side (`common: true`) contains navigation/system commands and is not subject to this ordering.

## Dependencies

- `ratatui` + `crossterm` for terminal rendering
- `tokio` for async runtime (rt-multi-thread, macros, time, process)
- `pulldown-cmark` for markdown parsing (`markdown/`)
- `clap` for CLI argument parsing
- `reqwest` (rustls, Unix sockets), `serde`/`serde_json`, `toml`, `url` for the uruk HTTP client

## Testing and Checks

Unit tests sit next to the code (`#[cfg(test)]`, fixtures in `test_support.rs`); `update` is pure, so most behavior is tested as `update(model, msg)` assertions. `tests/contract.rs` is the contract test below.

Run in `tui/`: `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked` (what `hooks/pre-push` runs after `pnpm check`; `make build` also builds the release binary, `make install` links it as `urukui`). Lints and `clippy.toml` are copied from ur's workspace.

`tests/contract.rs` starts the workspace `node packages/cli/dist/main.js server` on a temp `URUK_HOME` with a free `http_port` and calls every client method over the socket and TCP. It needs `packages/cli/dist` (`pnpm typecheck` in the repo root) and `node` on `PATH`. When a route the TUI uses changes in `packages/contract`, update `api.rs`/`client.rs` and this test together.
