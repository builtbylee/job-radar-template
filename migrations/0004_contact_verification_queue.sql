CREATE TABLE contact_verifications (
  company TEXT PRIMARY KEY,
  contact_name TEXT NOT NULL,
  contact_title TEXT NOT NULL,
  candidate_email TEXT,
  candidate_classification TEXT NOT NULL,
  linkedin_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (
    status IN (
      'queued',
      'reveal_pending',
      'verified',
      'not_found',
      'failed'
    )
  ),
  wiza_reveal_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_action_at INTEGER NOT NULL,
  verified_name TEXT,
  verified_title TEXT,
  verified_email TEXT,
  verified_linkedin TEXT,
  verified_at INTEGER,
  credits_used INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_contact_verifications_due
  ON contact_verifications(enabled, status, next_action_at);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('bulk_wiza_enabled', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('contact_verification_queue_version', '', 0);
