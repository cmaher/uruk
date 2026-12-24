-- Subagent workers: which helper of a session works on a claimed ticket. A worker belongs
-- to one session (cascade-deleted with it); a claim may name one of that session's workers.
-- AUTOINCREMENT so a deleted worker's id is never reused.
CREATE TABLE agent_worker (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES agent_session(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    harness_agent_id TEXT NULL,
    agent_type TEXT NULL,
    started_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    ended_at TEXT NULL,
    UNIQUE (session_id, name),
    UNIQUE (session_id, harness_agent_id)
);

CREATE INDEX agent_worker_session ON agent_worker (session_id);

ALTER TABLE ticket_claim ADD COLUMN worker_id INTEGER NULL REFERENCES agent_worker(id) ON DELETE SET NULL;
