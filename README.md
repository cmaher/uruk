# uruk

A ticket engine: projects, tickets, features and roadmaps in a local SQLite database, served by a per-user `uruk-server` over a Unix socket and driven by the `uruk` CLI.

## Web UI

The server also serves a web UI and the API over loopback TCP when `http_port` is set:

1. Add `http_port = 7477` (any free port) to `~/.uruk/config.toml`.
2. Restart the server so it listens on the port and creates `~/.uruk/token`: `make service-restart` (or `launchctl kickstart -k gui/$(id -u)/dev.uruk.server`; or rerun `uruk server` in the foreground).
3. `uruk web` prints the login link (`--open` opens it in the browser). Anyone with the token can use the API, so treat it like a password; `uruk token rotate` replaces it and logs every browser and remote client out. Rotate rather than editing `~/.uruk/token` by hand.
4. Optional, tailnet access: `make tailnet` serves it over HTTPS on the same port with `tailscale serve`, refusing if anything else already uses that port; `make tailnet-off` removes it. `uruk web` then also prints the tailnet link.

Other machines can use the CLI against it with `URUK_URL=https://<machine>.<tailnet>.ts.net:<port>` and `URUK_TOKEN=<token from uruk token show>`.

## Development

```sh
mise install   # node 24 + pnpm
pnpm install   # also installs the pre-push hook
pnpm check     # typecheck, lint, test, audit
```
