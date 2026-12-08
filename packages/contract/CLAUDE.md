# @uruk/contract

Shared wire types only: zod request/response schemas and their inferred types, the `{data}` success and `{error:{code,message}}` error envelopes, the `ErrorCode` union with `httpStatusFor`, and the `routes` table (method + path per operation) shared by server and CLI.

- Depends only on zod. Must never import `@uruk/core` (a test may, as a devDependency, to check that the error codes match).
- No business logic and no HTTP client/server code.
- Responses carry external IDs only (`gs-42`, `F-3`, `R-1`), never internal integer PKs.
