# @uruk/cli

The `uruk` binary (commander). A thin HTTP client over the server's Unix socket using `@uruk/contract` types and `routes`; `uruk server` calls `startServer` from `@uruk/server`. Never opens the DB directly.

Every command supports `--output text|json` (env `OUTPUT_FORMAT`; any other value is a usage error) and `--describe`. JSON output is the server's response body byte for byte; commands that work locally (`brain clone|sections|sync|import-ur`, `project init`, `dream`, `web`, `token`; external programs run through `src/bin.ts`, argv only, never a shell) print their own `{data}` envelope.

Exit codes (`src/errors.ts`):

- 0 ok (also when the stdout reader closes early, e.g. `| head`)
- 1 the server answered with an error envelope, printed as `error[<code>]: <message>`; or a local step failed: a program run through `src/bin.ts` (git, gh, rex, tailscale, the opener; `FailedError`), including a `brain sync` rebase conflict, or any `uruk dream` failure (`DreamError`, as `ur dream`)
- 2 usage or local setup error: bad args, empty IDs, no-op updates, set/clear flag conflicts, no project for the cwd, bad `config.toml`, bad `OUTPUT_FORMAT` / `URUK_TIMEOUT_MS`
- 3 server not reachable: connection refused/missing socket (with the `uruk server` hint), EACCES, resets, a non-envelope reply, or no answer within `URUK_TIMEOUT_MS` (default 30000)

Remote mode: `URUK_URL` + `URUK_TOKEN` (both or neither) or `[remote] url, token` in config.toml (which must then have no group/other permission bits) make the client `fetch` `<url>/api/...` with `Authorization: Bearer` (`src/transport.ts`; redirects refused). Commands that touch this machine's files (`brain clone|sections|sync|import-ur`, `project init`, `dream`, `web`, `token`) refuse in remote mode (exit 2, `isLocalOnly` in `src/remote.ts`, checked in a `preAction` hook); `uruk server` refuses unless `--local`.

`uruk web` prints the login link(s) (`/login#token=…`: the token rides in the fragment, never sent to the server); `uruk token show|rotate` reads/atomically replaces `$URUK_HOME/token` (the server re-reads it per request). `src/tailnet.ts` + `src/tailnet-cli.ts` back `scripts/tailnet.sh` (`make tailnet` / `tailnet-off`): only ever adds or removes the exact handler `/ → http://127.0.0.1:<http_port>` on HTTPS port `http_port`, refusing on anything else; the tailscale CLI is `$TAILSCALE`, else on PATH, else the macOS app.

`uruk dream start` runs the Rex CLI (`$REX`, else `rex` on PATH; missing is exit 2 and records nothing; `src/rex.ts`, argv only): `rex ls --json`, `rex new <brain> -c <root> --json` when no session has the brain's name, then `rex run -s <brain> -c <root> --label dream --focus=false --json -- claude "/brain:dream <brain>"`, and records the block as a dream run. `uruk dream due` reindexes the brain first, so new cross-section links count. `uruk ticket close` prints a one-line nudge on stderr when an active working stream of the ticket's checked-out brain cites it (`src/dream-nudge.ts`; a failed check is a warning, the close still succeeds). Tests stub rex; never run the real one.

Config is loaded lazily, so `--help` and `--describe` work without a server or a valid config.

Tests are e2e: start `startServer` on a temp `URUK_HOME`, spawn the built binary, assert on JSON output and exit codes.
