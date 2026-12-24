-- to_verify joined open, in_progress and in_review as unfinished work: widen the seeded
-- "Open" and "Epics" views where they still have their seeded queries (user-edited views
-- are left alone).
UPDATE view SET query = 'status:open,in_progress,in_review,to_verify'
WHERE name = 'Open' AND query = 'status:open,in_progress,in_review';

UPDATE view SET query = 'status:open,in_progress,in_review,to_verify is:top'
WHERE name = 'Epics' AND query = 'status:open,in_progress,in_review is:top';

-- Seed a "To verify" view after the existing ones, only in a DB that has views (a DB with
-- none seeds its defaults at first start) and no view of that name. The rank is the last
-- rank plus a middle digit: a valid key sorting after it. The ID comes from the view_seq
-- counter (never below the highest seq in use); the counter then moves past it.
INSERT INTO view (seq, name, query, columns, rank, created_at, updated_at)
SELECT max((SELECT next FROM view_seq WHERE id = 1), coalesce((SELECT max(seq) + 1 FROM view), 1)), 'To verify', 'status:to_verify', '[]',
       (SELECT max(rank) FROM view) || 'V',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM view)
  AND NOT EXISTS (SELECT 1 FROM view WHERE name = 'To verify');

UPDATE view_seq SET next = max(next, coalesce((SELECT max(seq) + 1 FROM view), 1)) WHERE id = 1;
