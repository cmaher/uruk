-- uruk initial schema. Never edit after merge; schema changes are new numbered files.
-- Internal integer PKs everywhere; external IDs are <project.key>-<seq>, F-<seq>, R-<seq>.
-- Timestamps are RFC 3339 UTC strings.

CREATE TABLE project (
    id INTEGER PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    root_dir TEXT NULL UNIQUE,
    next_seq INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE repo (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    -- relative to project.root_dir
    path TEXT NOT NULL,
    UNIQUE (project_id, name)
);

CREATE TABLE roadmap (
    id INTEGER PRIMARY KEY,
    seq INTEGER UNIQUE NOT NULL,
    parent_id INTEGER NULL REFERENCES roadmap(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'backlog',
    rank TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE feature (
    id INTEGER PRIMARY KEY,
    seq INTEGER UNIQUE NOT NULL,
    roadmap_id INTEGER NULL REFERENCES roadmap(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'backlog',
    rank TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE ticket (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES project(id),
    seq INTEGER NOT NULL,
    repo_id INTEGER NULL REFERENCES repo(id),
    feature_id INTEGER NULL REFERENCES feature(id),
    parent_id INTEGER NULL REFERENCES ticket(id),
    type TEXT NOT NULL DEFAULT 'task',
    status TEXT NOT NULL DEFAULT 'open',
    priority INTEGER NOT NULL DEFAULT 2,
    rank TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    branch TEXT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, seq)
);

CREATE TABLE ticket_alias (
    alias TEXT PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES ticket(id) ON DELETE CASCADE
);

-- Non-INTEGER primary key columns are declared NOT NULL explicitly: SQLite
-- otherwise allows NULLs in them.
CREATE TABLE edge (
    source_id INTEGER NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
    target_id INTEGER NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('blocks', 'relates_to')),
    PRIMARY KEY (source_id, target_id, kind)
);

CREATE TABLE meta (
    ticket_id INTEGER NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (ticket_id, key)
);

CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
    timestamp TEXT NOT NULL,
    author TEXT NOT NULL,
    message TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX idx_ticket_project_status ON ticket(project_id, status);
CREATE INDEX idx_ticket_parent ON ticket(parent_id);
CREATE INDEX idx_ticket_feature ON ticket(feature_id);
CREATE INDEX idx_edge_target_kind ON edge(target_id, kind);
