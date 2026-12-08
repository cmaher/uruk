# @uruk/server

Hono app served by `@hono/node-server` on the Unix socket (`~/.uruk/server.sock`, mode 0600). Validates requests with `@uruk/contract`, calls `@uruk/core` managers, and maps `UrukError` to the error envelope via `httpStatusFor`; unknown errors become `internal` and are logged. Exports `startServer(config)`. It is the only process that opens the DB.

- Every route is registered with `mount(routes.X, handler)` (`mount.ts`): method, path and query/body schemas come from the contract `routes` table. Never register a route with raw `app.get`/`app.post`.
- `startServer` holds the single-writer lock `<db_path>.lock` (pid inside) for the DB's lifetime, keeps `$URUK_HOME` 0700 and creates the DB files 0600.

Tests use `app.request()` through `testApp()` (`testing.ts`): validation, error mapping and one happy path per route. `testApp` turns on `checkResponses`, so every 200 response must match its contract schema exactly (extra keys fail).
