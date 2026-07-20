ALTER TABLE companies ADD COLUMN contact_email TEXT;
ALTER TABLE companies ADD COLUMN contact_email_status TEXT;

CREATE TABLE outreach_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_title TEXT NOT NULL,
  job_url TEXT NOT NULL,
  job_location TEXT,
  status TEXT NOT NULL CHECK (
    status IN (
      'research_queued',
      'reveal_pending',
      'list_pending',
      'draft_ready',
      'awaiting_approval',
      'sending',
      'sent',
      'rejected',
      'failed',
      'send_failed'
    )
  ),
  contact_name TEXT,
  contact_title TEXT,
  contact_email TEXT,
  contact_email_status TEXT,
  contact_linkedin TEXT,
  wiza_reveal_id TEXT,
  wiza_list_id TEXT,
  research_attempts INTEGER NOT NULL DEFAULT 0,
  next_action_at INTEGER NOT NULL,
  draft_subject TEXT,
  draft_text TEXT,
  draft_html TEXT,
  approval_token_hash TEXT,
  approval_expires_at INTEGER,
  approved_at INTEGER,
  rejected_at INTEGER,
  sent_at INTEGER,
  gmail_message_id TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(company, job_id),
  FOREIGN KEY(company) REFERENCES companies(name) ON DELETE CASCADE
);

CREATE INDEX idx_outreach_cases_due
  ON outreach_cases(status, next_action_at);

CREATE UNIQUE INDEX idx_outreach_approval_token
  ON outreach_cases(approval_token_hash)
  WHERE approval_token_hash IS NOT NULL;
