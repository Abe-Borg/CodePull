-- A document rendered again from its saved tree, when the renderer improves. The earlier file is
-- kept on disk as an earlier version, and both checksums are recorded. Never inside a document.
CREATE TABLE reissues (
  id          TEXT PRIMARY KEY,
  pull_id     TEXT NOT NULL REFERENCES pulls(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('pdf','docx')),
  reissued_at TEXT NOT NULL,
  old_path    TEXT NOT NULL,                 -- the earlier file, relative to the artifacts root
  old_sha256  TEXT NOT NULL,
  new_sha256  TEXT NOT NULL,
  app_version TEXT NOT NULL
);
CREATE INDEX ix_reissues_pull ON reissues(pull_id, reissued_at);
