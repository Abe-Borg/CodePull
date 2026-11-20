-- The queue job a Claude run worked for: a search for the job's page, or a look at the page. The
-- queue shows what Claude cost on each pull, on each plan and on the queue as a whole from this.
ALTER TABLE agent_runs ADD COLUMN job_id TEXT;

-- Runs recorded before this column. A search for a page logged its job when it started; a look at
-- the page kept its job in its result. Logs are trimmed, so a search older than them stays unlinked:
-- it still counts toward the monthly total, as before.
UPDATE agent_runs
   SET job_id = (SELECT l.job_id FROM logs l
                  WHERE l.run_id = agent_runs.id AND l.event = 'fallback_nav.started'
                    AND l.job_id IS NOT NULL
                  ORDER BY l.id LIMIT 1)
 WHERE kind = 'fallback_nav' AND job_id IS NULL;
UPDATE agent_runs
   SET job_id = json_extract(result_json, '$.jobIds[0]')
 WHERE kind = 'fallback_nav' AND job_id IS NULL AND prompt_hash = 'visual'
   AND json_valid(result_json) AND json_array_length(result_json, '$.jobIds') = 1;

CREATE INDEX ix_agent_runs_job ON agent_runs(job_id);
