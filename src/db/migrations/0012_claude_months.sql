-- What Claude cost in each calendar month (UTC), counted when each reply is recorded. The month's
-- spending limit is checked against this, and the top bar shows it. Counting by the month a run
-- began would miss the calls of a run that is continued in a later month.
--
-- Not content: "Delete all content" keeps it, so deleting does not reset the limit.
CREATE TABLE claude_months (
  month TEXT PRIMARY KEY,
  -- Everything sent: plain input, cache reads and cache writes.
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  est_cost_usd REAL NOT NULL DEFAULT 0
);

-- Runs recorded before this table carry no date for each reply, so each counts in the month it
-- began: the figure the top bar showed for them until now.
INSERT INTO claude_months(month, input_tokens, output_tokens, est_cost_usd)
SELECT substr(created_at, 1, 7),
       SUM(input_tokens + cache_read_tokens + cache_write_tokens),
       SUM(output_tokens),
       SUM(est_cost_usd)
  FROM agent_runs
 GROUP BY substr(created_at, 1, 7);
