ALTER TABLE companies
  ADD COLUMN coverage_baseline_count INTEGER;

ALTER TABLE companies
  ADD COLUMN coverage_suspicious_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE watchlist_pages
  ADD COLUMN coverage_baseline_size INTEGER;

ALTER TABLE watchlist_pages
  ADD COLUMN coverage_suspicious_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS job_observations (
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  url TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (
    decision IN ('title_excluded', 'location_excluded', 'alert_queued', 'alerted')
  ),
  reason TEXT,
  first_observed_at INTEGER NOT NULL,
  last_observed_at INTEGER NOT NULL,
  alerted_at INTEGER,
  PRIMARY KEY (company, job_id),
  FOREIGN KEY (company) REFERENCES companies(name) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_job_observations_last_observed
  ON job_observations(last_observed_at);

CREATE TABLE IF NOT EXISTS alert_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'delivered', 'dead_letter')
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

CREATE INDEX IF NOT EXISTS idx_alert_outbox_due
  ON alert_outbox(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS coverage_incidents (
  source_type TEXT NOT NULL CHECK (source_type IN ('company', 'watchlist')),
  source_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
  reason TEXT NOT NULL,
  baseline_count INTEGER NOT NULL,
  observed_count INTEGER NOT NULL,
  consecutive_count INTEGER NOT NULL,
  first_detected_at INTEGER NOT NULL,
  last_detected_at INTEGER NOT NULL,
  resolved_at INTEGER,
  PRIMARY KEY (source_type, source_name)
);

CREATE INDEX IF NOT EXISTS idx_coverage_incidents_status
  ON coverage_incidents(status, last_detected_at);
