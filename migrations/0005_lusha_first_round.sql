CREATE TABLE lusha_contact_verifications (
  company TEXT PRIMARY KEY,
  contact_name TEXT NOT NULL,
  contact_title TEXT NOT NULL,
  company_domains TEXT NOT NULL,
  linkedin_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (
    status IN (
      'queued',
      'searched',
      'verified',
      'not_found',
      'mismatch',
      'failed'
    )
  ),
  lusha_contact_id TEXT,
  expected_reveal_credits INTEGER,
  verified_name TEXT,
  verified_title TEXT,
  verified_email TEXT,
  verified_linkedin TEXT,
  verified_at INTEGER,
  search_credits INTEGER NOT NULL DEFAULT 0,
  enrich_credits INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_lusha_contact_verifications_status
  ON lusha_contact_verifications(enabled, status);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_first_round_enabled', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_first_round_version', '', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_first_round_credits_used', '0', 0);
