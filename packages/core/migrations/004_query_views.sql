-- Ticket query support and saved views.
-- ticket_fts is an external-content FTS5 index over ticket title and body,
-- kept in sync by the triggers below and rebuilt once here for existing rows.

CREATE VIRTUAL TABLE ticket_fts USING fts5(
    title,
    body,
    content = 'ticket',
    content_rowid = 'id',
    tokenize = 'unicode61'
);

CREATE TRIGGER ticket_fts_ai AFTER INSERT ON ticket BEGIN
    INSERT INTO ticket_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
END;

CREATE TRIGGER ticket_fts_ad AFTER DELETE ON ticket BEGIN
    INSERT INTO ticket_fts (ticket_fts, rowid, title, body)
        VALUES ('delete', old.id, old.title, old.body);
END;

CREATE TRIGGER ticket_fts_au AFTER UPDATE OF id, title, body ON ticket BEGIN
    INSERT INTO ticket_fts (ticket_fts, rowid, title, body)
        VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO ticket_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
END;

INSERT INTO ticket_fts (ticket_fts) VALUES ('rebuild');

-- Saved ticket queries. External ID is V-<seq>; columns is a JSON array of
-- column keys (empty = the client's default columns).
CREATE TABLE view (
    id INTEGER PRIMARY KEY,
    seq INTEGER UNIQUE NOT NULL,
    name TEXT NOT NULL UNIQUE,
    query TEXT NOT NULL,
    columns TEXT NOT NULL DEFAULT '[]',
    rank TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- The next view seq; a counter so deleted views' IDs are never reissued.
CREATE TABLE view_seq (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next INTEGER NOT NULL
);
INSERT INTO view_seq (id, next) VALUES (1, 1);
