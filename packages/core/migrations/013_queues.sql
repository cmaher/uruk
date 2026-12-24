-- Work queues: named, ordered lists of tickets (from any project) saying what to work on
-- next. There is no queue table: a queue exists while it has items, and `main` is the
-- default name. rank is a fractional index (rank.ts) within one queue. Closed tickets keep
-- their row (hidden by clients, back in place on reopen); deleting a ticket deletes its
-- items. A ticket is in a queue at most once.
CREATE TABLE queue_item (
    id INTEGER PRIMARY KEY,
    queue TEXT NOT NULL,
    ticket_id INTEGER NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
    rank TEXT NOT NULL,
    added_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (queue, ticket_id)
);

CREATE INDEX queue_item_rank ON queue_item (queue, rank);

-- A session can bind to one queue (its own work list): others add work to it by naming the
-- queue or the session, and the bound session is mailed when they do. NULL: unbound.
ALTER TABLE agent_session ADD COLUMN queue TEXT NULL;
