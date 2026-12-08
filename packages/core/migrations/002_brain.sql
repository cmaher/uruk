-- Brain registry: brains are markdown git repos; a project is a section of one brain.
-- Paths are absolute. default_for is an absolute directory prefix: projects whose
-- root sits under it default to this brain; the brain with NULL default_for is the fallback.

CREATE TABLE brain (
    id INTEGER PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    path TEXT UNIQUE NOT NULL,
    remote TEXT NULL,
    default_for TEXT NULL,
    created_at TEXT,
    updated_at TEXT
);

ALTER TABLE project ADD COLUMN brain_id INTEGER NULL REFERENCES brain(id);
-- Relative to brain.path; NULL means projects/<key>.
ALTER TABLE project ADD COLUMN brain_section TEXT NULL;
