-- Ideas: a title and notes in an optional project (NULL = general), numbered and aliased like
-- features and roadmaps (mcraft-I1, I-1), and optionally promoted to one of them.

-- Rebuilt to let plan_seq count ideas.
CREATE TABLE plan_seq_new (
    scope TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('feature', 'roadmap', 'idea')),
    next INTEGER NOT NULL,
    PRIMARY KEY (scope, kind)
);
INSERT INTO plan_seq_new (scope, kind, next) SELECT scope, kind, next FROM plan_seq;
DROP TABLE plan_seq;
ALTER TABLE plan_seq_new RENAME TO plan_seq;

CREATE TABLE idea (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NULL REFERENCES project(id),
    seq INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'promoted', 'dropped')),
    -- What it was promoted to: exactly one of these when promoted, else neither.
    feature_id INTEGER NULL UNIQUE REFERENCES feature(id),
    roadmap_id INTEGER NULL UNIQUE REFERENCES roadmap(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((feature_id IS NOT NULL) + (roadmap_id IS NOT NULL) = (status = 'promoted'))
);
CREATE UNIQUE INDEX idx_idea_project_seq ON idea (ifnull(project_id, 0), seq);

CREATE TABLE idea_alias (
    alias TEXT PRIMARY KEY NOT NULL,
    item_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE
);
