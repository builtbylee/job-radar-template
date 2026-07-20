CREATE TABLE enrichment_provider_benchmark (
  company TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (
    provider IN ('bettercontact', 'fullenrich')
  ),
  cohort TEXT NOT NULL CHECK (
    cohort IN (
      'missing_email',
      'unverified_email',
      'user_verified_control'
    )
  ),
  contact_name TEXT NOT NULL,
  contact_title TEXT NOT NULL,
  company_domain TEXT NOT NULL,
  linkedin_url TEXT,
  baseline_email TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'submitted', 'complete', 'not_found', 'failed')
  ),
  request_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_action_at INTEGER NOT NULL,
  result_name TEXT,
  result_title TEXT,
  result_email TEXT,
  result_email_status TEXT,
  identity_match INTEGER CHECK (identity_match IN (0, 1)),
  credits_used REAL,
  last_error TEXT,
  submitted_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company, provider)
);

CREATE INDEX idx_enrichment_provider_benchmark_due
  ON enrichment_provider_benchmark(enabled, status, next_action_at);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('enrichment_benchmark_enabled', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('enrichment_benchmark_queue_version', '', 0);
