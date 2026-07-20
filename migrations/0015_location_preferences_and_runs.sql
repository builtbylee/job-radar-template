CREATE TABLE IF NOT EXISTS target_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (
    kind IN ('london', 'new_york_city', 'remote_us', 'custom')
  ),
  label TEXT NOT NULL COLLATE NOCASE,
  match_value TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_target_locations_label
  ON target_locations(label COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS scheduled_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scheduled_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  status TEXT NOT NULL CHECK (
    status IN ('running', 'succeeded', 'partial_failure', 'failed')
  ),
  companies_checked INTEGER NOT NULL DEFAULT 0,
  watchlist_pages_checked INTEGER NOT NULL DEFAULT 0,
  jobs_observed INTEGER NOT NULL DEFAULT 0,
  title_matches INTEGER NOT NULL DEFAULT 0,
  location_matches INTEGER NOT NULL DEFAULT 0,
  alerts_queued INTEGER NOT NULL DEFAULT 0,
  alerts_delivered INTEGER NOT NULL DEFAULT 0,
  company_failures INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_scheduled_runs_started
  ON scheduled_runs(started_at DESC);
