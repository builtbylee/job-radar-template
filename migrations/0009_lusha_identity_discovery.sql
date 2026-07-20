CREATE TABLE lusha_identity_discovery (
  company TEXT PRIMARY KEY,
  company_domain TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('recruiting', 'people')),
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'searching', 'candidate_found', 'not_found', 'failed')
  ),
  discovered_name TEXT,
  discovered_title TEXT,
  discovered_linkedin TEXT,
  lusha_contact_id TEXT,
  expected_reveal_credits INTEGER,
  search_credits INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_lusha_identity_discovery_status
  ON lusha_identity_discovery(status, phase);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_identity_discovery_enabled', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_identity_discovery_version', '', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_identity_discovery_credits_used', '0', 0);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('lusha_identity_discovery_claim_until', '0', 0);
