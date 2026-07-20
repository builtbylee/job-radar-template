CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS companies (
  name TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  identifier TEXT NOT NULL,
  contact_name TEXT,
  contact_title TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  next_check_at INTEGER NOT NULL,
  last_checked_at INTEGER,
  last_success_at INTEGER,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_companies_due
  ON companies(enabled, next_check_at);

CREATE TABLE IF NOT EXISTS seen_jobs (
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  alerted_at INTEGER NOT NULL,
  PRIMARY KEY (company, job_id),
  FOREIGN KEY (company) REFERENCES companies(name) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_seen_jobs_alerted_at
  ON seen_jobs(alerted_at);
