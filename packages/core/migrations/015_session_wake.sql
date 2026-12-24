-- Waking idle sessions: the Rex pane a session runs in (from the hook's environment), when its
-- last turn ended (cleared by the next prompt or tool call: only a session waiting at an empty
-- prompt is wakeable) and when it was last woken for mail or queue work.
ALTER TABLE agent_session ADD COLUMN rex_block TEXT NULL;
ALTER TABLE agent_session ADD COLUMN rex_server TEXT NULL;
ALTER TABLE agent_session ADD COLUMN turn_ended_at TEXT NULL;
ALTER TABLE agent_session ADD COLUMN woken_at TEXT NULL;
