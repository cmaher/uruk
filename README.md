# uruk

A ticket engine: projects, tickets, features, roadmaps and ideas in a local SQLite database, served by a per-user `uruk-server` over a Unix socket and driven by the `uruk` CLI.

## IDs

Tickets are `<project>-<n>` (`mcraft-12`). Features and roadmaps are numbered within their project too (`mcraft-F1`, `mcraft-R1`), or on their own when they belong to no project (general: `F-93`, `R-14`); so are ideas (`mcraft-I1`, `I-1`). A feature can hold tickets, and a roadmap features and roadmaps, from any project. IDs changed by a move or a project rename keep working, ignoring case for features, roadmaps and ideas, and their numbers are never reused.

## Ideas

An idea is something that might be worth doing: a title and optional notes, for a project or in general. `uruk idea add "…"` records one and `uruk idea list` shows the open ones. When it becomes planned work, `uruk idea promote <id> --to feature` (or `roadmap`) creates that from it and links the two; `uruk idea drop <id>` sets it aside and `restore` brings it back.

## Web UI

The server also serves a web UI and the API over loopback TCP when `http_port` is set:

1. Add `http_port = 7477` (any free port) to `~/.uruk/config.toml`.
2. Restart the server so it listens on the port: `make service-restart` (or `launchctl kickstart -k gui/$(id -u)/dev.uruk.server`; or rerun `uruk server` in the foreground).
3. `uruk web` prints the URL (`--open` opens it in the browser).
4. Optional, tailnet access: `make tailnet` serves it over HTTPS on the same port with `tailscale serve`, refusing if anything else already uses that port; `make tailnet-off` removes it. `uruk web` then also prints the tailnet URL.

uruk has no authentication: anyone who can reach the port can use the API. Exposure is controlled by binding only: the Unix socket, loopback TCP, and the tailnet through `tailscale serve`.

Other machines can use the CLI against it with `URUK_URL=https://<machine>.<tailnet>.ts.net:<port>` (or `[remote] url = "…"` in their `~/.uruk/config.toml`).

## Terminal UI

`urukui` is a keyboard-driven terminal UI for tickets, features and roadmaps. `make install` builds it (`cargo build --release` in `tui/`) and links it next to `uruk`; run `urukui`. It finds the server the way the CLI does: `URUK_URL`, else `[remote] url` in `~/.uruk/config.toml`, else the Unix socket. If the server is unreachable it prints why and exits 1. It has no config file; the theme is the same `theme` setting the web UI uses. Press `~` in the app for the key reference (`tui/help.md`) and `?` for commands.

## Brain

Project knowledge lives in a git brain repo, by default `~/.uruk/brain` (`$URUK_HOME/brain`): `uruk brain clone main --remote <url>` or `uruk brain add main` registers it there; each project is a section `projects/<key>/`. `uruk brain sync --all` commits, pulls and pushes them; `make brain-sync` runs that in the background every 15 minutes (`make brain-sync-off` stops it).

## Development

```sh
mise install   # node 24 + pnpm + rust
pnpm install   # also installs the pre-push hook
pnpm check     # typecheck, lint, test, audit
```

The pre-push hook also runs `cargo fmt --check`, `cargo clippy` and `cargo test` in `tui/` (Rust comes from `mise install`, on its `stable` channel).
