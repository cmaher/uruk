# @uruk/server

Hono app served by `@hono/node-server` on the Unix socket (`~/.uruk/server.sock`, mode 0600) and, when `http_port` is set in config.toml, on loopback TCP (`http_host`, default 127.0.0.1; non-loopback hosts are refused). One app serves both. Validates requests with `@uruk/contract`, calls `@uruk/core` managers, and maps `UrukError` to the error envelope via `httpStatusFor`; unknown errors become `internal` and are logged. Exports `startServer(config)`. It is the only process that opens the DB.

- Every API route (`/api/...`) is registered with `mount(routes.X, handler)` (`mount.ts`): method, path and query/body schemas come from the contract `routes` table. Never register an API route with raw `app.get`/`app.post`; the only raw routes are `/login` (`auth.ts`) and the SPA catch-all (`static.ts`, registered last).
- Auth (`auth.ts`) is always mounted and fails closed: only requests the socket listener tags with `SOCKET_ENV` skip it. TCP needs `Authorization: Bearer <token>` (on `/api`) or the `uruk_session` cookie (HMAC of the token) set by `GET /login?token=`; cookie-authenticated mutations need a same-origin `Origin`. The token file `$URUK_HOME/token` (0600) is read per request, so rewriting it rotates the token and invalidates cookies.
- `static.ts` serves `packages/web/dist`: `/assets/*` immutable, everything else `no-cache`, SPA fallback to index.html, 503 page when the build is missing; unknown `/api/*` stays the 404 envelope.
- `startServer` holds the single-writer lock `<db_path>.lock` (pid inside) for the DB's lifetime, keeps `$URUK_HOME` 0700 and creates the DB files 0600.

Tests use `app.request()` through `testApp()` (`testing.ts`, requests tagged as socket requests): validation, error mapping and one happy path per route. `testApp` turns on `checkResponses`, so every 200 response must match its contract schema exactly (extra keys fail). TCP and auth behavior is tested over a real ephemeral port in `http.test.ts`.
