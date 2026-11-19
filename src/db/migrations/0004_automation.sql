-- Claude runs keep a resumable transcript, a progress log and their results.
ALTER TABLE agent_runs ADD COLUMN log_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_runs ADD COLUMN summary TEXT;
ALTER TABLE agent_runs ADD COLUMN result_json TEXT NOT NULL DEFAULT '{"pullIds":[],"jobIds":[]}';
ALTER TABLE agent_runs ADD COLUMN options_json TEXT NOT NULL DEFAULT '{"includeDocx":false,"forceRefresh":false}';
ALTER TABLE agent_runs ADD COLUMN prompt_hash TEXT NOT NULL DEFAULT '';

-- A remark shown beside a job or pull. It is never rendered into a document.
ALTER TABLE queue_jobs ADD COLUMN note TEXT;
ALTER TABLE pulls ADD COLUMN note TEXT;

-- Site catalog: code lists, chapter addresses and the section markers seen on loaded chapters.
-- Holds identifiers and short titles only. Never section text.
CREATE TABLE catalog (
  site_id    TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('codes','toc','outline')),
  key        TEXT NOT NULL,
  value_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (site_id, kind, key)
);
