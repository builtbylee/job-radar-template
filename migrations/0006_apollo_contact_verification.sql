CREATE TABLE apollo_contact_verifications (
  company TEXT PRIMARY KEY,
  contact_name TEXT NOT NULL,
  contact_title TEXT NOT NULL,
  company_domains TEXT NOT NULL,
  linkedin_url TEXT,
  candidate_email TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'verified', 'not_found', 'mismatch', 'failed')
  ),
  verified_name TEXT,
  verified_title TEXT,
  verified_email TEXT,
  verified_linkedin TEXT,
  verified_at INTEGER,
  credits_used INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_apollo_contact_verifications_status
  ON apollo_contact_verifications(enabled, status);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('apollo_verification_enabled', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('apollo_verification_version', '', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('apollo_credits_used', '0', 0);
