CREATE TABLE hunter_email_verifications (
  company TEXT PRIMARY KEY,
  contact_name TEXT NOT NULL,
  contact_title TEXT NOT NULL,
  candidate_email TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (
    status IN (
      'queued',
      'valid',
      'accept_all',
      'invalid',
      'disposable',
      'unknown',
      'failed'
    )
  ),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_action_at INTEGER NOT NULL,
  hunter_score INTEGER,
  checked_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_hunter_email_verifications_due
  ON hunter_email_verifications(enabled, status, next_action_at);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('hunter_verification_enabled', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('hunter_verification_queue_version', '', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('hunter_verification_charged_units', '0', 0);
