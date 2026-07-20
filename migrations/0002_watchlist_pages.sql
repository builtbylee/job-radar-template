CREATE TABLE IF NOT EXISTS watchlist_pages (
  name TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  content_hash TEXT,
  next_check_at INTEGER NOT NULL,
  last_checked_at INTEGER,
  last_changed_at INTEGER,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_watchlist_pages_due
  ON watchlist_pages(enabled, next_check_at);
