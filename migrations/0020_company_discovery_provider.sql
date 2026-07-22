-- Optional external company discovery. Provider results are normalized and
-- cached server-side so API keys never reach the browser and repeated searches
-- do not spend credits unnecessarily.

CREATE TABLE IF NOT EXISTS company_discovery_queries (
  cache_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('pdl')),
  kind TEXT NOT NULL CHECK (kind IN ('autocomplete', 'sector')),
  query_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('loading', 'ready')),
  credits_used INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_company_discovery_queries_expiry
  ON company_discovery_queries(expires_at);

CREATE TABLE IF NOT EXISTS company_discovery_results (
  cache_key TEXT NOT NULL,
  provider_company_id TEXT NOT NULL,
  display_name TEXT NOT NULL COLLATE NOCASE,
  website TEXT,
  industry TEXT,
  location_name TEXT,
  result_count INTEGER,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (cache_key, provider_company_id),
  FOREIGN KEY (cache_key) REFERENCES company_discovery_queries(cache_key)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_company_discovery_results_name
  ON company_discovery_results(display_name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS company_discovery_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL CHECK (provider IN ('pdl')),
  provider_company_id TEXT NOT NULL,
  display_name TEXT NOT NULL COLLATE NOCASE,
  website TEXT,
  industry TEXT,
  location_name TEXT,
  status TEXT NOT NULL DEFAULT 'needs_feed' CHECK (
    status IN ('needs_feed', 'dismissed')
  ),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  UNIQUE (provider, provider_company_id)
);

CREATE INDEX IF NOT EXISTS idx_company_discovery_candidates_status
  ON company_discovery_candidates(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS company_discovery_usage (
  usage_date TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('pdl')),
  credits_used INTEGER NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (usage_date, provider)
);
