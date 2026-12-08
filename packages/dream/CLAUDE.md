# @uruk/dream

The mechanical half of the brain:dream skill, ported from `ur dream` (`~/projects/ur/crates/ur/src/dream/`). A library: `src/index.ts` exports one function per subcommand (`dreamConfig`, `dreamLint`, `dreamRefs`, `dreamCheck`, `dreamTry`), each taking a brain directory and returning the JSON-able result `ur dream <sub>` printed. The caller resolves which brain; this package knows no project or server.

- **Parity with ur:** same DREAM.md parsing and validation, lint findings, ref parsing, output field names and array order, and the same `.dream/state.json` text (state written by ur loads, and vice versa). `src/golden.test.ts` compares against `fixtures/goldens/`, made by `scripts/goldens.sh` (runs `ur dream` on `fixtures/flat` under a throwaway `UR_CONFIG`; rerun it when the fixture changes). `packages/dream/biome.json` keeps biome off `fixtures/`: it would reformat the fixture markdown and the verbatim `state.json`.
- **Sections:** a brain with `shared/` or `projects/<key>/` is sectioned (`src/layout.ts`); DREAM.md folder paths (`reference`, `working`) apply inside each section present on disk, so sparse checkouts lint what they have and links into absent sections are not judged. A brain with neither is one root section, exactly as in ur.
- **Patterns** are Rust `regex` syntax; `src/regex.ts` translates `(?P<name>…)` and leading inline flags. Globs follow Rust `glob::Pattern` (`src/glob.ts`).
- **Checks:** DREAM.md check commands run as argv (no shell), 8 at a time, 60 s timeout; failures become states (`exit-N`, `timeout`, `missing-command`), never errors. An injected `TicketLookup` resolves refs of the `ticket` kind (closed or missing: done; open: not done) instead of the command; its errors propagate.
- Only `dreamCheck` writes, and only `<brain>/.dream/state.json`. Throw `DreamError` for user-facing failures.
- Not yet ported: candidates, status, harvest, review, reviewed.
