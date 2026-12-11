-- Agent mail: short messages to one agent session, or to a ticket (delivered to whichever
-- session holds it when mail is taken; unheld ticket mail waits). Read messages are pruned
-- a week after they were read.

CREATE TABLE agent_message (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Null when sent by no session, or once the sender is pruned.
    from_session_id INTEGER NULL REFERENCES agent_session(id) ON DELETE SET NULL,
    -- Mail to a pruned session goes with it.
    to_session_id INTEGER NULL REFERENCES agent_session(id) ON DELETE CASCADE,
    to_ticket_id INTEGER NULL REFERENCES ticket(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT NULL,
    read_by_session_id INTEGER NULL REFERENCES agent_session(id) ON DELETE SET NULL,
    CHECK ((to_session_id IS NULL) <> (to_ticket_id IS NULL))
);

CREATE INDEX agent_message_to_session ON agent_message (to_session_id, read_at);
CREATE INDEX agent_message_to_ticket ON agent_message (to_ticket_id, read_at);
