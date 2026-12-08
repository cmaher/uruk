-- Brain search index: one row per markdown file in a brain's working tree,
-- refreshed by an mtime + size scan. brain_doc_fts is an external-content FTS5 index
-- over title and body, kept in sync by the triggers below.

ALTER TABLE brain ADD COLUMN indexed_at TEXT NULL;

CREATE TABLE brain_doc (
    id INTEGER PRIMARY KEY,
    brain_id INTEGER NOT NULL REFERENCES brain(id) ON DELETE CASCADE,
    -- Relative to brain.path, '/'-separated.
    rel_path TEXT NOT NULL,
    title TEXT NOT NULL,
    mtime_ms INTEGER NOT NULL,
    -- Bytes; with mtime_ms, a change in either means the file is re-read.
    size INTEGER NOT NULL,
    body TEXT NOT NULL,
    UNIQUE (brain_id, rel_path)
);

CREATE VIRTUAL TABLE brain_doc_fts USING fts5(
    title,
    body,
    content = 'brain_doc',
    content_rowid = 'id',
    tokenize = 'porter unicode61'
);

CREATE TRIGGER brain_doc_ai AFTER INSERT ON brain_doc BEGIN
    INSERT INTO brain_doc_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
END;

CREATE TRIGGER brain_doc_ad AFTER DELETE ON brain_doc BEGIN
    INSERT INTO brain_doc_fts (brain_doc_fts, rowid, title, body)
        VALUES ('delete', old.id, old.title, old.body);
END;

CREATE TRIGGER brain_doc_au AFTER UPDATE ON brain_doc BEGIN
    INSERT INTO brain_doc_fts (brain_doc_fts, rowid, title, body)
        VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO brain_doc_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
END;
