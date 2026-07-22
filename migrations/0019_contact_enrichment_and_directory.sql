ALTER TABLE companies ADD COLUMN company_domain TEXT;
ALTER TABLE companies ADD COLUMN contact_linkedin_url TEXT;

ALTER TABLE watchlist_pages ADD COLUMN company_domain TEXT;
ALTER TABLE watchlist_pages ADD COLUMN contact_linkedin_url TEXT;

ALTER TABLE secondary_contacts ADD COLUMN contact_linkedin_url TEXT;

CREATE TABLE IF NOT EXISTS contact_enrichment_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL CHECK (source_type IN ('company', 'watchlist')),
  source_name TEXT NOT NULL,
  contact_id INTEGER,
  provider TEXT NOT NULL CHECK (
    provider IN ('wiza', 'lusha', 'hunter', 'bettercontact', 'fullenrich')
  ),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN (
      'queued', 'submitted', 'complete', 'not_found', 'failed',
      'accepted', 'rejected', 'cancelled'
    )
  ),
  input_name TEXT NOT NULL,
  input_title TEXT,
  input_email TEXT,
  input_linkedin_url TEXT,
  input_company_domain TEXT,
  source_revision INTEGER NOT NULL,
  request_id TEXT,
  provider_contact_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_action_at INTEGER NOT NULL,
  result_name TEXT,
  result_title TEXT,
  result_email TEXT,
  result_email_status TEXT,
  result_linkedin_url TEXT,
  provider_evidence TEXT,
  credits_used REAL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  submitted_at INTEGER,
  completed_at INTEGER,
  reviewed_at INTEGER,
  reviewed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_contact_enrichment_due
  ON contact_enrichment_jobs(status, next_action_at);

CREATE INDEX IF NOT EXISTS idx_contact_enrichment_source
  ON contact_enrichment_jobs(source_type, source_name, contact_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_enrichment_active
  ON contact_enrichment_jobs(
    source_type,
    source_name,
    COALESCE(contact_id, 0),
    provider
  )
  WHERE status IN ('queued', 'submitted', 'complete');

CREATE TABLE IF NOT EXISTS contact_enrichment_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  http_status INTEGER,
  credits_used REAL,
  error_summary TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (job_id) REFERENCES contact_enrichment_jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_contact_enrichment_attempts_job
  ON contact_enrichment_attempts(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS employer_directory (
  directory_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL COLLATE NOCASE,
  source_type TEXT NOT NULL CHECK (source_type IN ('company', 'watchlist')),
  provider TEXT,
  identifier TEXT,
  careers_url TEXT,
  watchlist_url TEXT,
  source_version TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_employer_directory_name
  ON employer_directory(display_name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS employer_directory_sectors (
  directory_key TEXT NOT NULL,
  sector TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (directory_key, sector),
  FOREIGN KEY (directory_key) REFERENCES employer_directory(directory_key)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_employer_directory_sector
  ON employer_directory_sectors(sector COLLATE NOCASE, directory_key);
