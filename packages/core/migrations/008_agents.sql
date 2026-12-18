-- Agent presence. agent_session: one row per harness session (Claude Code, Codex, agy),
-- registered and kept alive by hooks; stale after 30 minutes without a heartbeat, pruned
-- once ended or unseen for 24 hours. ticket_claim: at most one holding session per ticket.

-- AUTOINCREMENT: a pruned session's id (and so its name) is never handed out again, so a
-- late heartbeat from a pruned session cannot touch another one.
CREATE TABLE agent_session (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    harness TEXT NOT NULL CHECK (harness IN ('claude', 'codex', 'agy')),
    harness_session_id TEXT NOT NULL,
    host TEXT NOT NULL,
    -- The harness process, matched against a CLI call's ancestors on the same host.
    pid INTEGER NOT NULL,
    cwd TEXT NOT NULL,
    repo_id INTEGER NULL REFERENCES repo(id) ON DELETE SET NULL,
    branch TEXT NULL,
    started_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    ended_at TEXT NULL,
    UNIQUE (harness, harness_session_id, host)
);

CREATE INDEX agent_session_host_pid ON agent_session (host, pid);

CREATE TABLE ticket_claim (
    ticket_id INTEGER PRIMARY KEY REFERENCES ticket(id) ON DELETE CASCADE,
    session_id INTEGER NOT NULL REFERENCES agent_session(id) ON DELETE CASCADE,
    claimed_at TEXT NOT NULL
);

CREATE INDEX ticket_claim_session ON ticket_claim (session_id);

-- in_review joined open and in_progress as active work: widen the seeded "Open" view where
-- it still has its seeded query (user-edited views are left alone).
UPDATE view SET query = 'status:open,in_progress,in_review'
WHERE name = 'Open' AND query = 'status:open,in_progress';
