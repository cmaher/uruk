# @uruk/server

Hono app served by `@hono/node-server` on the Unix socket (`~/.uruk/server.sock`, mode 0600). Validates requests with `@uruk/contract`, calls `@uruk/core` managers, and maps `UrukError` to the error envelope via `httpStatusFor`; unknown errors become `internal` and are logged. Exports `startServer(config)`. It is the only process that opens the DB.

Tests use `app.request()`: validation, error mapping and one happy path per route.
