ALTER TABLE companies ADD COLUMN display_name TEXT;
ALTER TABLE companies ADD COLUMN careers_url TEXT;
ALTER TABLE companies ADD COLUMN source_origin TEXT NOT NULL DEFAULT 'seed'
  CHECK (source_origin IN ('seed', 'dashboard'));
ALTER TABLE companies ADD COLUMN dashboard_managed INTEGER NOT NULL DEFAULT 0
  CHECK (dashboard_managed IN (0, 1));
ALTER TABLE companies ADD COLUMN seed_version TEXT;
ALTER TABLE companies ADD COLUMN archived_at INTEGER;
ALTER TABLE companies ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE companies ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN updated_by TEXT;

UPDATE companies
SET display_name = name,
    seed_version = 'legacy',
    created_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
    updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE display_name IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_display_name_active
  ON companies(display_name COLLATE NOCASE)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_companies_archived
  ON companies(archived_at, enabled);

ALTER TABLE watchlist_pages ADD COLUMN display_name TEXT;
ALTER TABLE watchlist_pages ADD COLUMN contact_name TEXT;
ALTER TABLE watchlist_pages ADD COLUMN contact_title TEXT;
ALTER TABLE watchlist_pages ADD COLUMN contact_email TEXT;
ALTER TABLE watchlist_pages ADD COLUMN contact_email_status TEXT;
ALTER TABLE watchlist_pages ADD COLUMN source_origin TEXT NOT NULL DEFAULT 'seed'
  CHECK (source_origin IN ('seed', 'dashboard'));
ALTER TABLE watchlist_pages ADD COLUMN dashboard_managed INTEGER NOT NULL DEFAULT 0
  CHECK (dashboard_managed IN (0, 1));
ALTER TABLE watchlist_pages ADD COLUMN seed_version TEXT;
ALTER TABLE watchlist_pages ADD COLUMN archived_at INTEGER;
ALTER TABLE watchlist_pages ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE watchlist_pages ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE watchlist_pages ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE watchlist_pages ADD COLUMN updated_by TEXT;

UPDATE watchlist_pages
SET display_name = name,
    seed_version = 'legacy',
    created_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
    updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE display_name IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_display_name_active
  ON watchlist_pages(display_name COLLATE NOCASE)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_watchlist_archived
  ON watchlist_pages(archived_at, enabled);

CREATE TABLE IF NOT EXISTS secondary_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL CHECK (source_type IN ('company', 'watchlist')),
  source_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  contact_title TEXT,
  contact_email TEXT,
  contact_email_status TEXT CHECK (
    contact_email_status IS NULL OR
    contact_email_status IN ('unverified', 'valid', 'user_verified')
  ),
  archived_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_secondary_contacts_source
  ON secondary_contacts(source_type, source_name, archived_at);

CREATE TABLE IF NOT EXISTS catalog_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_audit_entity
  ON catalog_audit_log(entity_type, entity_key, created_at DESC);

CREATE TABLE IF NOT EXISTS job_suppressions (
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  url TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_observed_at INTEGER NOT NULL,
  PRIMARY KEY (company, job_id),
  FOREIGN KEY (company) REFERENCES companies(name) ON DELETE CASCADE
);

CREATE TABLE job_observations_new (
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  url TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (
    decision IN (
      'title_excluded',
      'location_excluded',
      'baseline_suppressed',
      'alert_queued',
      'alerted'
    )
  ),
  reason TEXT,
  first_observed_at INTEGER NOT NULL,
  last_observed_at INTEGER NOT NULL,
  alerted_at INTEGER,
  PRIMARY KEY (company, job_id),
  FOREIGN KEY (company) REFERENCES companies(name) ON DELETE CASCADE
);

INSERT INTO job_observations_new (
  company, job_id, title, location, url, decision, reason,
  first_observed_at, last_observed_at, alerted_at
)
SELECT
  company, job_id, title, location, url, decision, reason,
  first_observed_at, last_observed_at, alerted_at
FROM job_observations;

DROP TABLE job_observations;
ALTER TABLE job_observations_new RENAME TO job_observations;

CREATE INDEX IF NOT EXISTS idx_job_observations_last_observed
  ON job_observations(last_observed_at);

CREATE TABLE alert_outbox_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN (
      'pending', 'processing', 'delivered', 'dead_letter', 'cancelled'
    )
  ),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  delivered_at INTEGER,
  UNIQUE (company, job_id),
  FOREIGN KEY (company) REFERENCES companies(name) ON DELETE CASCADE
);

INSERT INTO alert_outbox_new (
  id, company, job_id, title, location, url, status, attempts,
  next_attempt_at, last_error, created_at, updated_at, delivered_at
)
SELECT
  id, company, job_id, title, location, url, status, attempts,
  next_attempt_at, last_error, created_at, updated_at, delivered_at
FROM alert_outbox;

DROP TABLE alert_outbox;
ALTER TABLE alert_outbox_new RENAME TO alert_outbox;

CREATE INDEX IF NOT EXISTS idx_alert_outbox_due
  ON alert_outbox(status, next_attempt_at);

DELETE FROM settings
WHERE key IN ('catalog_version', 'watchlist_version', 'schedule_version');
