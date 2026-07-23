ALTER TABLE outreach_cases ADD COLUMN contact_method TEXT
  CHECK (contact_method IS NULL OR contact_method IN ('gmail', 'email', 'linkedin', 'phone', 'other'));
ALTER TABLE outreach_cases ADD COLUMN contacted_manually_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN manual_contact_note TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_done_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN reply_received_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN reply_note TEXT;
ALTER TABLE outreach_cases ADD COLUMN outcome TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_status TEXT
  CHECK (
    follow_up_status IS NULL OR follow_up_status IN (
      'checking', 'awaiting_approval', 'sending', 'sent',
      'reply_detected', 'rejected', 'send_failed', 'send_unknown', 'cancelled'
    )
  );
ALTER TABLE outreach_cases ADD COLUMN follow_up_thread_id TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_reply_checked_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_draft_subject TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_draft_text TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_draft_html TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_approval_token_hash TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_approval_expires_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_draft_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE outreach_cases ADD COLUMN follow_up_outbound_message_id TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_gmail_message_id TEXT;
ALTER TABLE outreach_cases ADD COLUMN follow_up_send_attempted_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_sent_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_reconcile_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outreach_cases ADD COLUMN follow_up_reconcile_next_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_notified_at INTEGER;
ALTER TABLE outreach_cases ADD COLUMN follow_up_last_error TEXT;

UPDATE outreach_cases
SET contact_method = 'gmail',
    follow_up_at = sent_at + 432000000
WHERE sent_at IS NOT NULL
  AND gmail_message_id IS NOT NULL
  AND contact_method IS NULL;

CREATE INDEX IF NOT EXISTS idx_outreach_follow_up_due
  ON outreach_cases(follow_up_status, follow_up_at);
CREATE INDEX IF NOT EXISTS idx_outreach_follow_up_token
  ON outreach_cases(follow_up_approval_token_hash);
CREATE INDEX IF NOT EXISTS idx_outreach_follow_up_reconcile
  ON outreach_cases(follow_up_status, follow_up_reconcile_next_at);

CREATE TABLE IF NOT EXISTS outreach_follow_up_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  channel TEXT,
  draft_revision INTEGER,
  outcome TEXT,
  error_class TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (case_id) REFERENCES outreach_cases(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_outreach_follow_up_audit_case
  ON outreach_follow_up_audit(case_id, created_at DESC);
