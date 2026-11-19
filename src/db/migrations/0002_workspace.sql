ALTER TABLE plans ADD COLUMN request_text TEXT NOT NULL DEFAULT '';
ALTER TABLE plans ADD COLUMN mode TEXT NOT NULL DEFAULT 'quick';
ALTER TABLE plans ADD COLUMN facts_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE plans ADD COLUMN questions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE pull_items ADD COLUMN source_url TEXT;
ALTER TABLE pulls ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pulls ADD COLUMN text_changed INTEGER NOT NULL DEFAULT 0;
CREATE TABLE job_items(job_id TEXT NOT NULL REFERENCES queue_jobs(id), item_id TEXT UNIQUE NOT NULL REFERENCES pull_items(id), PRIMARY KEY(job_id,item_id));
CREATE INDEX ix_job_items_job ON job_items(job_id);
CREATE VIRTUAL TABLE pulls_fts USING fts5(pull_id UNINDEXED,target_canonical,code_title,header_line,raw_text);
CREATE TRIGGER pulls_search_insert AFTER INSERT ON pulls BEGIN
  INSERT INTO pulls_fts VALUES(new.id,new.target_canonical,new.code_title,new.header_line,new.raw_text);
END;
INSERT INTO pulls_fts SELECT id,target_canonical,code_title,header_line,raw_text FROM pulls;
