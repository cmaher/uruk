# @uruk/contract

Shared wire types only: zod request/response schemas and their inferred types, the `{data}` success and `{error:{code,message}}` error envelopes, the `ErrorCode` union with `httpStatusFor`, and the `routes` table (method + path per operation) shared by server and CLI.

- Depends only on zod. Must never import `@uruk/core`. It mirrors core's string unions (`ERROR_CODES`, ticket types/statuses, plan statuses, edge kinds); `packages/server/src/contract-parity.test.ts` checks they match, so change both together.
- `routes` pairs each operation's method + `:param` path with its body/query/response schemas; `buildPath` fills params.
- `plan-ref.ts` is the one grammar for feature, roadmap and idea IDs (`parsePlanRef`, `formatPlanRef`), used by the query language and core.
- No business logic and no HTTP client/server code.
- Responses carry external IDs only (`gs-42`; `gs-F3`, `gs-R1`, or `F-93`, `R-14` for features and roadmaps in no project; ideas `gs-I1`, `I-1`), never internal integer PKs.
- `queues.ts`: queue item/next schemas and the add/rank bodies (at most one / exactly one of `first|before|after`); the `queue` change kind carries queue names.
