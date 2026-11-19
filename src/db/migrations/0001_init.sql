CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

-- ───────── Accounts & sessions ─────────
CREATE TABLE accounts (
  id               TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,                 -- 'upcodes' | 'nfpa-link' | ...
  label            TEXT NOT NULL,                 -- user-chosen, e.g. "Work UpCodes". Shown to the LLM.
  login_hint       TEXT,                          -- optional display string (e.g. email) ONLY if user opts in. Never sent to LLM.
  partition_name   TEXT NOT NULL UNIQUE,          -- 'persist:acct-<id>'
  is_default       INTEGER NOT NULL DEFAULT 0,    -- at most one default per site (partial unique index below)
  has_saved_password INTEGER NOT NULL DEFAULT 0,  -- boolean; the secret itself lives in OS credential store only
  keychain_ref     TEXT,                          -- opaque ref/service-account key into OS store; NOT the secret
  status           TEXT NOT NULL DEFAULT 'needs_login'
                   CHECK (status IN ('needs_login','ok','expired','blocked','disabled')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_accounts_default_per_site ON accounts(site_id) WHERE is_default = 1;
CREATE UNIQUE INDEX uq_accounts_label_per_site ON accounts(site_id, label);

CREATE TABLE sessions (                            -- health history, one current row per account
  account_id       TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  state            TEXT NOT NULL CHECK (state IN ('signed_in','signed_out','unknown')),
  last_checked_at  TEXT NOT NULL,
  last_signed_in_at TEXT,
  last_failure_reason TEXT,                        -- e.g. 'redirected_to_login', 'challenge'
  entitlement_note TEXT                            -- what the adapter observed (e.g. plan banner text) — free text, not interpreted
);

-- ───────── Library ─────────
CREATE TABLE pulls (
  id               TEXT PRIMARY KEY,
  -- exact cache key (see §15.1)
  site_id          TEXT NOT NULL,
  jurisdiction     TEXT NOT NULL,                 -- adapter slug, e.g. 'california', 'wyoming', 'colorado', 'nfpa'
  code_id          TEXT NOT NULL,                 -- adapter code slug, e.g. 'ca-electric-code-2022'
  edition          TEXT NOT NULL,                 -- normalized, e.g. '2022', '2024'
  target_canonical TEXT NOT NULL,                 -- canonical section id, e.g. '695.3', '695.4(B)'
  scope_kind       TEXT NOT NULL CHECK (scope_kind IN ('section','subsection','article','chapter','custom')),
  scope_hash       TEXT NOT NULL,                 -- sha256 of canonical scope descriptor ('' normalised to 'full' for whole section)
  -- provenance (R7)
  source_url       TEXT NOT NULL,
  pulled_at        TEXT NOT NULL,
  account_id       TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  account_label    TEXT NOT NULL,                 -- denormalised so it survives account deletion
  adoption_banner_raw TEXT,                       -- exact header text(s) read from the page (R13)
  is_model_text    INTEGER NOT NULL DEFAULT 0,    -- derived by code from adoption_banner_raw; NEVER set by LLM
  code_title       TEXT NOT NULL,                 -- e.g. 'California Electrical Code 2022'
  header_line      TEXT NOT NULL,                 -- the PDF header line text
  app_version      TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  adapter_version  TEXT NOT NULL,
  -- content
  tree_json        TEXT NOT NULL,                 -- SectionTree (§7). Verbatim.
  raw_text         TEXT NOT NULL,                 -- DOM-derived raw lines joined by \n (the new "machine copy")
  raw_line_count   INTEGER NOT NULL,
  adoption_table_json TEXT,                       -- parsed 'Adopting Agency' table (§11.4), if present
  -- verification
  verify_status    TEXT NOT NULL CHECK (verify_status IN ('verified','verified_with_warnings','failed')),
  verify_report_json TEXT NOT NULL,               -- §13.6
  needs_review     INTEGER NOT NULL DEFAULT 0,    -- human review flag
  reviewed_at      TEXT,
  reviewed_by_note TEXT,
  superseded_by    TEXT REFERENCES pulls(id),     -- set when a refresh replaces it; older rows kept (history)
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','deleted'))
);
-- Exactly one ACTIVE pull per exact key:
CREATE UNIQUE INDEX uq_pulls_active_key ON pulls(site_id, jurisdiction, code_id, edition, target_canonical, scope_kind, scope_hash)
  WHERE status = 'active';
CREATE INDEX ix_pulls_lookup ON pulls(target_canonical, jurisdiction, code_id, edition);
CREATE INDEX ix_pulls_pulled_at ON pulls(pulled_at);

CREATE TABLE artifacts (
  id               TEXT PRIMARY KEY,
  pull_id          TEXT REFERENCES pulls(id) ON DELETE CASCADE,
  bundle_id        TEXT REFERENCES bundles(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('pdf','docx','tree_json','raw_txt','screenshot','html_snapshot','verify_report','index_md','index_csv','gaps_md','manifest_json','zip')),
  path             TEXT NOT NULL,                 -- relative to artifacts root
  sha256           TEXT NOT NULL,
  bytes            INTEGER NOT NULL,
  created_at       TEXT NOT NULL,
  CHECK ((pull_id IS NOT NULL) OR (bundle_id IS NOT NULL))
);

-- ───────── Projects & plans ─────────
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description_text TEXT NOT NULL,   -- the user's raw dump, stored locally
  facts_json TEXT,                                   -- ProjectFacts (§14.6) once extracted
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('drafting','awaiting_approval','approved','running','complete','cancelled')),
  settings_json TEXT NOT NULL,                       -- caps: max_items, max_xref_depth, max_xref_items, default account id, refresh policy
  created_at TEXT NOT NULL, approved_at TEXT, completed_at TEXT
);

CREATE TABLE pull_items (                            -- one row per planned/requested pull (what the plan says)
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('project_fact','user','xref','agent_suggestion')),
  parent_item_id TEXT REFERENCES pull_items(id),     -- for xref items
  xref_depth INTEGER NOT NULL DEFAULT 0,
  -- the target (§7.5)
  site_id TEXT NOT NULL, jurisdiction TEXT NOT NULL, code_id TEXT NOT NULL, edition TEXT NOT NULL,
  target_canonical TEXT NOT NULL, scope_kind TEXT NOT NULL DEFAULT 'section', scope_json TEXT,
  text_basis TEXT NOT NULL CHECK (text_basis IN ('jurisdiction_adopted','model_via_unamended_page')),
  reason TEXT NOT NULL,                              -- ONE LINE. Never rendered into PDFs (R5/R6).
  evidence_fact_ids_json TEXT,                       -- which ProjectFacts support it
  user_state TEXT NOT NULL DEFAULT 'proposed' CHECK (user_state IN ('proposed','approved','removed','edited')),
  account_id TEXT REFERENCES accounts(id),
  force_refresh INTEGER NOT NULL DEFAULT 0,
  resolved_pull_id TEXT REFERENCES pulls(id),        -- set when complete or when satisfied from cache
  satisfied_from_cache INTEGER NOT NULL DEFAULT 0,
  result TEXT CHECK (result IN ('complete','blocked','failed','skipped_duplicate','cancelled')),
  result_detail TEXT
);
CREATE INDEX ix_pull_items_plan ON pull_items(plan_id, ordinal);

-- ───────── Queue ─────────
CREATE TABLE queue_jobs (
  id TEXT PRIMARY KEY,
  pull_item_id TEXT REFERENCES pull_items(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id),   -- PINNED (R10)
  dedup_key TEXT NOT NULL,                            -- = exact cache key string + scope + force_refresh flag epoch
  status TEXT NOT NULL CHECK (status IN ('queued','searching','extracting','checking','complete','blocked','failed','cancelled')),
  blocked_reason TEXT CHECK (blocked_reason IN ('paywall','challenge','session_expired','not_found','layout_changed','network','verification_failed','user_action_required','rate_limited')),
  blocked_detail TEXT,
  priority INTEGER NOT NULL DEFAULT 100,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  not_before TEXT,                                    -- pacing/backoff scheduling
  checkpoint_json TEXT,                               -- resumable state: resolved URL, step reached, partial artifact paths
  chapter_group TEXT,                                 -- adapter chapter URL: lets worker batch same-page jobs
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_jobs_open_dedup ON queue_jobs(dedup_key) WHERE status IN ('queued','searching','extracting','checking','blocked');
CREATE INDEX ix_jobs_sched ON queue_jobs(account_id, status, not_before, priority);

CREATE TABLE bundles (
  id TEXT PRIMARY KEY, plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL,
  dir_path TEXT NOT NULL, created_at TEXT NOT NULL, summary_json TEXT NOT NULL
);

-- ───────── Agent state, usage, logs ─────────
CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('request','project_plan','xref_expand','fallback_nav')),
  plan_id TEXT REFERENCES plans(id), request_text TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','awaiting_user','complete','failed','cancelled')),
  messages_json TEXT NOT NULL,                        -- compacted transcript (NO secrets, NO page HTML)
  pending_question_json TEXT,                         -- ask_user payload when awaiting_user
  model TEXT NOT NULL, iterations INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  est_cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);  -- never holds secrets

CREATE TABLE logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL,
  level TEXT NOT NULL, component TEXT NOT NULL, event TEXT NOT NULL,
  job_id TEXT, pull_id TEXT, account_id TEXT, run_id TEXT,
  data_json TEXT                                      -- REDACTED. No HTML bodies, no cookies, no code text beyond ≤120 chars of heading.
);
CREATE INDEX ix_logs_ts ON logs(ts);