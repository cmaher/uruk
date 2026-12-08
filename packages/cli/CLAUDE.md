# @uruk/cli

The `uruk` binary (commander). A thin HTTP client over the server's Unix socket using `@uruk/contract` types and `routes`; `uruk server` calls `startServer` from `@uruk/server`. Never opens the DB directly.

Every command supports `--output text|json` (env `OUTPUT_FORMAT`) and `--describe`. Exit codes: 0 ok, 1 server error, 2 usage error, 3 server not reachable.

Tests are e2e: start `startServer` on a temp `URUK_HOME`, spawn the built binary, assert on JSON output and exit codes.
