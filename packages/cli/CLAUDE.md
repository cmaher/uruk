# @uruk/cli

The `uruk` binary (commander). A thin HTTP client over the server's Unix socket using `@uruk/contract` types and `routes`; `uruk server` calls `startServer` from `@uruk/server`. Never opens the DB directly.

Every command supports `--output text|json` (env `OUTPUT_FORMAT`; any other value is a usage error) and `--describe`. JSON output is the server's response body byte for byte; commands that work locally (`brain clone|sections|sync|import-ur`, `project init`, `dream`, `web`; external programs run through `src/bin.ts`, argv only, never a shell) print their own `{data}` envelope.

Exit codes (`src/errors.ts`):

- 0 ok (also when the stdout reader closes early, e.g. `| head`)
- 1 the server answered with an error envelope, printed as `error[<code>]: <message>`; or a local step failed: a program run through `src/bin.ts` (git, gh, rex, tailscale, the opener; `FailedError`), including a `brain sync` rebase conflict, or any `uruk dream` failure (`DreamError`, as `ur dream`)
- 2 usage or local setup error: bad args, empty IDs, no-op updates, set/clear flag conflicts, no project for the cwd, bad `config.toml`, bad `OUTPUT_FORMAT` / `URUK_TIMEOUT_MS`
- 3 server not reachable: connection refused/missing socket (with the `uruk server` hint), EACCES, resets, a non-envelope reply, or no answer within `URUK_TIMEOUT_MS` (default 30000)

Remote mode: `URUK_URL` or `[remote] url` in config.toml make the client `fetch` `<url>/api/...` (`src/transport.ts`; redirects refused). uruk has no authentication: no tokens or headers; a leftover `[remote] token` is a usage error saying so. Commands that touch this machine's files (`brain clone|sections|sync|import-ur`, `project init`, `dream`, `web`) refuse in remote mode (exit 2, `isLocalOnly` in `src/remote.ts`, checked in a `preAction` hook); `uruk server` refuses unless `--local`.

`uruk web [--open]` prints (opens) the plain local URL and, when uruk's tailscale serve handler is installed, the tailnet one. `src/tailnet.ts` + `src/tailnet-cli.ts` back `scripts/tailnet.sh` (`make tailnet` / `tailnet-off`): only ever adds or removes the exact handler `/ → http://127.0.0.1:<http_port>` on HTTPS port `http_port`, refusing on anything else; the tailscale CLI is `$TAILSCALE`, else on PATH, else the macOS app.

`uruk brain add` / `brain clone` default `--path` to `$URUK_HOME/brain` (the main brain lives at `~/.uruk/brain`); the default is refused when another registered brain already has that path, and in remote mode (`brainPath` in `src/commands/brain/paths.ts`).

`uruk dream start` runs the Rex CLI (`$REX`, else `rex` on PATH; missing is exit 2 and records nothing; `src/rex.ts`, argv only): `rex ls --json`, `rex new <brain> -c <root> --json` when no session has the brain's name, then `rex run -s <brain> -c <root> --label dream --focus=false --json -- claude "/brain:dream <brain>"`, and records the block as a dream run. `uruk dream due` reindexes the brain first, so new cross-section links count. `uruk ticket close` prints a one-line nudge on stderr when an active working stream of the ticket's checked-out brain cites it (`src/dream-nudge.ts`; a failed check is a warning, the close still succeeds). Tests stub rex; never run the real one.

Agent sessions (`src/session.ts`): a status change (`ticket update --status`, `close`, `open`), `ticket claim` and `ticket release` find the calling session by walking this process's ancestors in the `ps` table and taking the nearest pid that is a session (not ended) on this host (`localHost()`: `os.hostname()` up to the first `.`, the host name sessions use), with one request for the host's sessions; none means a human, and status changes then claim nothing (`claim`/`release` are exit 2). For status changes a failed lookup (no `ps`, an older server) is a stderr warning and the change goes ahead unclaimed; `claim`/`release` fail. Unit tests inject a fake process table; e2e tests register a session for the test process, the CLI's parent.

Agent hooks (`src/hooks/`): `uruk agent hook <claude|codex|agy> <start|beat|end>` reads the harness's hook JSON on stdin. Each adapter (`claude.ts`, `codex.ts`, `agy.ts`; event mapping and the formats it was checked against in its header comment) parses stdin into session id + cwd, names the harness process, and renders context in the harness's stdout format. `flow.ts` is harness-independent: start registers the nearest ancestor whose `ps` comm basename is the harness process (reusing `session.ts`'s walk), with the cwd's repo and git branch, and injects identity, held tickets and how to claim; beat heartbeats and speaks only on revival (or registers and introduces a session the server does not know); end ends the session. Any failure prints nothing, exits 0 and appends a line to `$URUK_HOME/hook.log` (the sanctioned exception to never swallowing errors); server calls time out after 1 s. Hook configs are not installed by uruk (dotfiles). Tests drive adapters with recorded stdin in `src/hooks/fixtures/` against a temp-home server, with an injected ancestry.

Config is loaded lazily, so `--help` and `--describe` work without a server or a valid config.

Tests are e2e: start `startServer` on a temp `URUK_HOME`, spawn the built binary, assert on JSON output and exit codes.
