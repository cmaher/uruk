-- Features and roadmaps belong to an optional project (NULL = general) and are numbered per
-- project: mcraft-F1, mcraft-R1, general F-93, R-14. Existing items are placed by where their
-- tickets are, renumbered per project in old-number order, and keep their old IDs as aliases.
-- Items staying general keep their number.

-- Roadmaps: the single project of the tickets under their subtree's features; without tickets,
-- the parent's project; with tickets from several projects, general.
CREATE TEMP TABLE roadmap_home AS
WITH RECURSIVE
sub(root, id) AS (
    SELECT id, id FROM roadmap
    UNION
    SELECT sub.root, r.id FROM roadmap r JOIN sub ON r.parent_id = sub.id
),
held(id, projects, project_id) AS (
    SELECT sub.root, count(DISTINCT t.project_id), min(t.project_id)
    FROM sub JOIN feature f ON f.roadmap_id = sub.id JOIN ticket t ON t.feature_id = f.id
    GROUP BY sub.root
),
placed(id, project_id) AS (
    SELECT r.id, CASE WHEN h.projects = 1 THEN h.project_id END
    FROM roadmap r LEFT JOIN held h ON h.id = r.id
    WHERE r.parent_id IS NULL
    UNION ALL
    SELECT r.id, CASE WHEN h.id IS NULL THEN p.project_id WHEN h.projects = 1 THEN h.project_id END
    FROM placed p JOIN roadmap r ON r.parent_id = p.id LEFT JOIN held h ON h.id = r.id
)
SELECT id, project_id FROM placed;

-- Features: the single project of their tickets; without tickets, their roadmap's project; with
-- tickets from several projects, general.
CREATE TEMP TABLE feature_home AS
SELECT f.id, CASE
    WHEN count(t.id) = 0 THEN h.project_id
    WHEN count(DISTINCT t.project_id) = 1 THEN min(t.project_id)
END AS project_id
FROM feature f
LEFT JOIN roadmap_home h ON h.id = f.roadmap_id
LEFT JOIN ticket t ON t.feature_id = f.id
GROUP BY f.id;

-- The next number per project key ('' = general) and kind. Keyed by the key's text and kept when
-- the project is deleted, so no number is ever issued twice.
CREATE TABLE plan_seq (
    scope TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('feature', 'roadmap')),
    next INTEGER NOT NULL,
    PRIMARY KEY (scope, kind)
);
INSERT INTO plan_seq (scope, kind, next)
SELECT '', 'feature', max(seq) + 1 FROM feature HAVING count(*) > 0
UNION ALL
SELECT '', 'roadmap', max(seq) + 1 FROM roadmap HAVING count(*) > 0
UNION ALL
SELECT p.key, 'feature', count(*) + 1 FROM feature_home h JOIN project p ON p.id = h.project_id GROUP BY p.id
UNION ALL
SELECT p.key, 'roadmap', count(*) + 1 FROM roadmap_home h JOIN project p ON p.id = h.project_id GROUP BY p.id;

-- Retired IDs in canonical form (F-12, mcraft-F3).
CREATE TABLE feature_alias (
    alias TEXT PRIMARY KEY NOT NULL,
    item_id INTEGER NOT NULL REFERENCES feature(id) ON DELETE CASCADE
);
INSERT INTO feature_alias (alias, item_id)
SELECT 'F-' || f.seq, f.id FROM feature f JOIN feature_home h ON h.id = f.id
WHERE h.project_id IS NOT NULL;

CREATE TABLE roadmap_alias (
    alias TEXT PRIMARY KEY NOT NULL,
    item_id INTEGER NOT NULL REFERENCES roadmap(id) ON DELETE CASCADE
);
INSERT INTO roadmap_alias (alias, item_id)
SELECT 'R-' || r.seq, r.id FROM roadmap r JOIN roadmap_home h ON h.id = r.id
WHERE h.project_id IS NOT NULL;

-- Rebuilt to replace the global UNIQUE on seq. Internal ids are kept, so links stay attached.
CREATE TABLE roadmap_new (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NULL REFERENCES project(id),
    seq INTEGER NOT NULL,
    parent_id INTEGER NULL REFERENCES roadmap(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'backlog',
    rank TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
);
INSERT INTO roadmap_new (id, project_id, seq, parent_id, title, body, status, rank, created_at, updated_at)
SELECT r.id, h.project_id,
    CASE WHEN h.project_id IS NULL THEN r.seq
        ELSE row_number() OVER (PARTITION BY h.project_id ORDER BY r.seq) END,
    r.parent_id, r.title, r.body, r.status, r.rank, r.created_at, r.updated_at
FROM roadmap r LEFT JOIN roadmap_home h ON h.id = r.id;
DROP TABLE roadmap;
ALTER TABLE roadmap_new RENAME TO roadmap;

CREATE TABLE feature_new (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NULL REFERENCES project(id),
    seq INTEGER NOT NULL,
    roadmap_id INTEGER NULL REFERENCES roadmap(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'backlog',
    rank TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
);
INSERT INTO feature_new (id, project_id, seq, roadmap_id, title, body, status, rank, created_at, updated_at)
SELECT f.id, h.project_id,
    CASE WHEN h.project_id IS NULL THEN f.seq
        ELSE row_number() OVER (PARTITION BY h.project_id ORDER BY f.seq) END,
    f.roadmap_id, f.title, f.body, f.status, f.rank, f.created_at, f.updated_at
FROM feature f LEFT JOIN feature_home h ON h.id = f.id;
DROP TABLE feature;
ALTER TABLE feature_new RENAME TO feature;

-- One number per project; ifnull puts every general item in one group (NULLs never conflict).
CREATE UNIQUE INDEX idx_feature_project_seq ON feature (ifnull(project_id, 0), seq);
CREATE UNIQUE INDEX idx_roadmap_project_seq ON roadmap (ifnull(project_id, 0), seq);

DROP TABLE feature_home;
DROP TABLE roadmap_home;
