-- Dream support. brain_link: markdown links from one brain section (`shared` or
-- `projects/<key>`) into another, rebuilt per brain on reindex; a link keeps its created_at
-- while it exists, so `uruk dream due` can count links new since the last dream run.
-- dream_run: one row per `uruk dream start` (an agent in a Rex block), finished by
-- `uruk dream finish`.

CREATE TABLE brain_link (
    brain_id INTEGER NOT NULL REFERENCES brain(id) ON DELETE CASCADE,
    -- Relative to brain.path, '/'-separated.
    from_path TEXT NOT NULL,
    to_path TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('markdown')),
    -- The link as written, e.g. `[Auth](../../other/reference/auth.md)`.
    evidence TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (brain_id, from_path, to_path, kind)
);

CREATE TABLE dream_run (
    id INTEGER PRIMARY KEY,
    brain_id INTEGER NOT NULL REFERENCES brain(id) ON DELETE CASCADE,
    started_at TEXT NOT NULL,
    -- The Rex block running the agent.
    rex_block TEXT NOT NULL,
    finished_at TEXT NULL,
    outcome TEXT NULL CHECK (outcome IN ('ok', 'failed', 'abandoned')),
    CHECK ((finished_at IS NULL) = (outcome IS NULL))
);

CREATE INDEX dream_run_brain ON dream_run (brain_id, started_at);
