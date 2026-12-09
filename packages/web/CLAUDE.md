# @uruk/web

The browser UI: React 19 + Vite SPA, react-router, TanStack Query, Tailwind CSS v4 + daisyUI v5 (every theme; with no `data-theme` on `<html>` light/dark follow the OS). Use daisyUI component classes; no other UI kit. Talks only to the server's `/api` over same-origin fetch with the session cookie; never imports core or server.

- `src/api/client.ts`: `ApiClient.call(route, input)` over the contract `routes` (the CLI client's pattern over `fetch`). Paths get the `/api` prefix (`apiPath`, a no-op once contract routes carry it). Each call has a 30s timeout (→ `ApiError("unreachable")`) combined with the caller's `signal`; a caller abort rethrows the `AbortError` and is never toasted. Failures throw `ApiError(code, message, status)`; any 401 calls the injected handler, which navigates to `/login-help`.
- `src/api/queries.ts`: `useApiQuery(name, input)` (passes TanStack's `signal`) / `useApiMutation(name, options)` (options pass through for optimistic edits; on success it first invalidates what the route touched, from `MUTATION_KIND`, else everything); query keys are `[routeName, input]`. `invalidateForChange` maps a change kind to the routes it touches (`AFFECTS`: items by path param ID, lists always). Add new routes to both maps when they land (`PlannedRouteName` holds names not in the contract yet).
- `src/live/useLiveUpdates.ts`: EventSource on `/api/events`, JSON `{kind, ids}` messages; `reset`, unknown kinds and unparsable data invalidate everything (the shared event schema moves to `@uruk/contract` with the SSE ticket, uruk-35; use it here then). Exponential backoff reconnect (1s..30s); each reconnect first calls `health` through `ApiClient`, so a 401 redirects to login help and stops the loop; a full invalidate after reconnecting. The factory is held in a ref, so the stream survives re-renders. Status feeds `ConnectionIndicator`.
- `src/toast.tsx`: module-level `ToastStore`; the QueryClient's Query/Mutation caches toast every failure as `error[code]: message` (except 401 and aborts); the same text within 5s shows once. Never swallow an error in a page; let the query/mutation fail.
- `src/app.tsx`: routes, QueryClient, and app singletons (`createApp`); pages in `src/pages/`, header in `src/shell/`.

Build: `vite build` → `dist/` (served by uruk-server); `make build`/`make install` run it. Vite aliases `@uruk/contract` to its `src`, so it needs no contract `dist`. `tsc -b` only type-checks here (declarations go to the ignored `build-types/`).

Dev: `pnpm --filter @uruk/web dev` proxies `^/api/` to `http://127.0.0.1:<http_port>` (`URUK_HTTP_PORT`, else `http_port` in `$URUK_HOME/config.toml`, else 7477) and injects `Authorization: Bearer` from `$URUK_HOME/token`, read on every request.

Tests: `*.test.ts` next to sources, run by the root vitest; start DOM tests with `// @vitest-environment happy-dom`. Inject fakes (`fetchImpl`, `EventSourceFactory`) rather than mocking globals.
