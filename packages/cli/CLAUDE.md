# @uruk/cli

The `uruk` binary (commander). A thin HTTP client over the server's Unix socket using `@uruk/contract` types and `routes`; `uruk server` calls `startServer` from `@uruk/server`. Never opens the DB directly.

Every command supports `--output text|json` (env `OUTPUT_FORMAT`; any other value is a usage error) and `--describe`. JSON output is the server's response body byte for byte; commands that work locally (`brain clone/sections/sync`, `project init`, which run git and gh with `execFile`, never a shell) print their own `{data}` envelope.

Exit codes (`src/errors.ts`):

- 0 ok (also when the stdout reader closes early, e.g. `| head`)
- 1 the server answered with an error envelope, printed as `error[<code>]: <message>`; or a local git/gh step failed (`FailedError`), including a `brain sync` rebase conflict
- 2 usage or local setup error: bad args, empty IDs, no-op updates, set/clear flag conflicts, no project for the cwd, bad `config.toml`, bad `OUTPUT_FORMAT` / `URUK_TIMEOUT_MS`
- 3 server not reachable: connection refused/missing socket (with the `uruk server` hint), EACCES, resets, a non-envelope reply, or no answer within `URUK_TIMEOUT_MS` (default 30000)

Config is loaded lazily, so `--help` and `--describe` work without a server or a valid config.

Tests are e2e: start `startServer` on a temp `URUK_HOME`, spawn the built binary, assert on JSON output and exit codes.
