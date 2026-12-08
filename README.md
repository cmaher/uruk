# uruk

A ticket engine: projects, tickets, features and roadmaps in a local SQLite database, served by a per-user `uruk-server` over a Unix socket and driven by the `uruk` CLI.

## Development

```sh
mise install   # node 24 + pnpm
pnpm install   # also installs the pre-push hook
pnpm check     # typecheck, lint, test, audit
```
