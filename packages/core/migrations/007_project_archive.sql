-- Archived projects drop out of the web UI's pickers; nothing else changes.
-- NULL = active; otherwise the ISO time it was archived.

ALTER TABLE project ADD COLUMN archived_at TEXT;
