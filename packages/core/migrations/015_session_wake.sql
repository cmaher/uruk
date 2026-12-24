-- Waking idle sessions: the Rex pane a session runs in (from the hook's environment) and when it
-- was last woken for mail or queue work.
ALTER TABLE agent_session ADD COLUMN rex_block TEXT NULL;
ALTER TABLE agent_session ADD COLUMN rex_server TEXT NULL;
ALTER TABLE agent_session ADD COLUMN woken_at TEXT NULL;
