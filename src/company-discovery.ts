const PDL_AUTOCOMPLETE_URL = "https://api.peopledatalabs.com/v5/autocomplete";
const PDL_COMPANY_SEARCH_URL = "https://api.peopledatalabs.com/v5/company/search";
const MAX_RESPONSE_BYTES = 768 * 1024;
const AUTOCOMPLETE_TTL_MS = 24 * 60 * 60 * 1000;
const SECTOR_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export const EXTERNAL_DISCOVERY_SECTORS = [
  "AI & machine learning",
  "Cybersecurity",
  "Developer tools & cloud",
  "Enterprise software",
  "Financial services",
  "Hardware & semiconductors",
  "Consumer & collaboration",
  "Other technology",
] as const;

export type ExternalDiscoverySector =
  (typeof EXTERNAL_DISCOVERY_SECTORS)[number];

const SECTOR_TERMS: Record<ExternalDiscoverySector, readonly string[]> = {
  "AI & machine learning": ["artificial intelligence", "machine learning"],
  Cybersecurity: ["cybersecurity", "computer and network security"],
  "Developer tools & cloud": ["software development", "cloud computing"],
  "Enterprise software": ["enterprise software", "it services and it consulting"],
  "Financial services": ["financial services", "banking", "payments"],
  "Hardware & semiconductors": ["semiconductor", "computer hardware"],
  "Consumer & collaboration": ["consumer services", "internet marketplace"],
  "Other technology": ["technology", "information services"],
};

export interface CompanyDiscoveryEnv {
  readonly DB: D1Database;
  readonly PDL_API_KEY?: string;
  readonly COMPANY_DISCOVERY_DAILY_LIMIT?: string;
  readonly COMPANY_DISCOVERY_RESULT_LIMIT?: string;
}

export interface CompanyDiscoveryResult {
  cacheKey: string;
  providerCompanyId: string;
  displayName: string;
  website: string | null;
  industry: string | null;
  locationName: string | null;
  resultCount: number | null;
  directoryKey: string | null;
  source: "pdl";
}

export interface CompanyDiscoveryCandidate {
  id: number;
  displayName: string;
  website: string | null;
  industry: string | null;
  locationName: string | null;
  monitoring: boolean;
}

export class CompanyDiscoveryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function companyDiscoveryJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const declared = Number.parseInt(request.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > 16 * 1024) {
    throw new CompanyDiscoveryError("Request body is too large", 413);
  }
  const raw = await request.arrayBuffer();
  if (raw.byteLength > 16 * 1024) {
    throw new CompanyDiscoveryError("Request body is too large", 413);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new CompanyDiscoveryError("Request body is not valid JSON", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CompanyDiscoveryError("Request body must be an object", 400);
  }
  return parsed as Record<string, unknown>;
}

function boundedInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed)
    ? Math.min(Math.max(parsed, min), max)
    : fallback;
}

export function companyDiscoveryResultLimit(env: CompanyDiscoveryEnv): number {
  return boundedInteger(env.COMPANY_DISCOVERY_RESULT_LIMIT, 10, 1, 20);
}

export function companyDiscoveryDailyLimit(env: CompanyDiscoveryEnv): number {
  return boundedInteger(env.COMPANY_DISCOVERY_DAILY_LIMIT, 20, 1, 1000);
}

export function companyDiscoveryConfigured(env: CompanyDiscoveryEnv): boolean {
  return Boolean(env.PDL_API_KEY?.trim());
}

function cleanInput(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new CompanyDiscoveryError(`${label} must be text`, 400);
  }
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) {
    throw new CompanyDiscoveryError(`${label} is not valid`, 400);
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new CompanyDiscoveryError(`${label} contains invalid characters`, 400);
  }
  return normalized;
}

function optionalText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  return normalized ? normalized.slice(0, maxLength) : null;
}

function websiteDomain(value: unknown): string | null {
  const raw = optionalText(value, 253);
  if (!raw) return null;
  const normalized = raw
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");
  if (
    normalized.includes("/") ||
    normalized.includes("@") ||
    !normalized.includes(".") ||
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

function providerId(value: unknown): string | null {
  const id = optionalText(value, 200);
  return id && /^[a-zA-Z0-9_-]+$/.test(id) ? id : null;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new CompanyDiscoveryError("Company provider response was too large", 502);
  }
  if (!response.body) {
    throw new CompanyDiscoveryError("Company provider returned an empty response", 502);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new CompanyDiscoveryError("Company provider response was too large", 502);
    }
    chunks.push(next.value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(merged));
  } catch {
    throw new CompanyDiscoveryError("Company provider returned invalid data", 502);
  }
}

async function pdlRequest(
  env: CompanyDiscoveryEnv,
  url: URL,
): Promise<Record<string, unknown>> {
  const apiKey = env.PDL_API_KEY?.trim();
  if (!apiKey) {
    throw new CompanyDiscoveryError("People Data Labs is not configured", 409);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "x-api-key": apiKey, accept: "application/json" },
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new CompanyDiscoveryError("Company provider timed out", 504);
    }
    throw new CompanyDiscoveryError("Company provider could not be reached", 502);
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new CompanyDiscoveryError("People Data Labs rejected the configured API key", 409);
    }
    if (response.status === 429) {
      throw new CompanyDiscoveryError("People Data Labs rate limit reached", 429);
    }
    throw new CompanyDiscoveryError("Company provider request failed", 502);
  }
  const parsed = await readBoundedJson(response);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CompanyDiscoveryError("Company provider returned invalid data", 502);
  }
  return parsed as Record<string, unknown>;
}

interface NormalizedResult {
  providerCompanyId: string;
  displayName: string;
  website: string | null;
  industry: string | null;
  locationName: string | null;
  resultCount: number | null;
}

function normalizeAutocomplete(
  payload: Record<string, unknown>,
  limit: number,
): NormalizedResult[] {
  const data = Array.isArray(payload.data) ? payload.data.slice(0, limit) : [];
  return data.flatMap((raw): NormalizedResult[] => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const item = raw as Record<string, unknown>;
    const meta = item.meta && typeof item.meta === "object" && !Array.isArray(item.meta)
      ? item.meta as Record<string, unknown>
      : {};
    const id = providerId(meta.id);
    const displayName = optionalText(meta.display_name ?? item.name, 160);
    if (!id || !displayName) return [];
    return [{
      providerCompanyId: id,
      displayName,
      website: websiteDomain(meta.website),
      industry: optionalText(meta.industry, 160),
      locationName: optionalText(meta.location_name, 240),
      resultCount: Number.isSafeInteger(item.count) ? Number(item.count) : null,
    }];
  });
}

function normalizeCompanySearch(
  payload: Record<string, unknown>,
  limit: number,
): NormalizedResult[] {
  const data = Array.isArray(payload.data) ? payload.data.slice(0, limit) : [];
  return data.flatMap((raw): NormalizedResult[] => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const item = raw as Record<string, unknown>;
    const location = item.location && typeof item.location === "object" && !Array.isArray(item.location)
      ? item.location as Record<string, unknown>
      : {};
    const id = providerId(item.id);
    const displayName = optionalText(item.display_name ?? item.name, 160);
    if (!id || !displayName) return [];
    return [{
      providerCompanyId: id,
      displayName,
      website: websiteDomain(item.website),
      industry: optionalText(item.industry_v2 ?? item.industry, 160),
      locationName: optionalText(location.name, 240),
      resultCount: null,
    }];
  });
}

function utcDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

async function reserveCredits(
  env: CompanyDiscoveryEnv,
  amount: number,
  now: number,
): Promise<void> {
  if (amount > companyDiscoveryDailyLimit(env)) {
    throw new CompanyDiscoveryError(
      "This search exceeds the daily company-discovery credit limit",
      429,
    );
  }
  const result = await env.DB.prepare(
    `INSERT INTO company_discovery_usage (
       usage_date, provider, credits_used, updated_at
     ) VALUES (?, 'pdl', ?, ?)
     ON CONFLICT(usage_date, provider) DO UPDATE SET
       credits_used = company_discovery_usage.credits_used + excluded.credits_used,
       updated_at = excluded.updated_at
     WHERE company_discovery_usage.credits_used + excluded.credits_used <= ?`,
  )
    .bind(utcDate(now), amount, now, companyDiscoveryDailyLimit(env))
    .run();
  if ((result.meta.changes ?? 0) !== 1) {
    throw new CompanyDiscoveryError("Daily company-discovery credit limit reached", 429);
  }
}

async function claimQuery(
  env: CompanyDiscoveryEnv,
  cacheKey: string,
  kind: "autocomplete" | "sector",
  queryText: string,
  now: number,
): Promise<void> {
  const result = await env.DB.prepare(
    `INSERT INTO company_discovery_queries (
       cache_key, provider, kind, query_text, status, credits_used,
       expires_at, created_at
     ) VALUES (?, 'pdl', ?, ?, 'loading', 0, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       kind = excluded.kind,
       query_text = excluded.query_text,
       status = 'loading',
       credits_used = 0,
       expires_at = excluded.expires_at,
       created_at = excluded.created_at
     WHERE company_discovery_queries.expires_at <= ?`,
  ).bind(cacheKey, kind, queryText, now + REQUEST_TIMEOUT_MS * 2, now, now).run();
  if ((result.meta.changes ?? 0) !== 1) {
    throw new CompanyDiscoveryError("This company search is already running", 409);
  }
}

async function releaseQueryClaim(
  env: CompanyDiscoveryEnv,
  cacheKey: string,
): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM company_discovery_queries WHERE cache_key = ? AND status = 'loading'",
  ).bind(cacheKey).run();
}

async function releaseCredits(
  env: CompanyDiscoveryEnv,
  amount: number,
  now: number,
): Promise<void> {
  if (amount <= 0) return;
  await env.DB.prepare(
    `UPDATE company_discovery_usage
     SET credits_used = MAX(credits_used - ?, 0), updated_at = ?
     WHERE usage_date = ? AND provider = 'pdl'`,
  )
    .bind(amount, now, utcDate(now))
    .run();
}

async function cacheResults(
  env: CompanyDiscoveryEnv,
  cacheKey: string,
  kind: "autocomplete" | "sector",
  queryText: string,
  results: readonly NormalizedResult[],
  creditsUsed: number,
  expiresAt: number,
  now: number,
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO company_discovery_queries (
         cache_key, provider, kind, query_text, status, credits_used,
         expires_at, created_at
       ) VALUES (?, 'pdl', ?, ?, 'ready', ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         kind = excluded.kind,
         query_text = excluded.query_text,
         status = 'ready',
         credits_used = excluded.credits_used,
         expires_at = excluded.expires_at,
         created_at = excluded.created_at`,
    ).bind(cacheKey, kind, queryText, creditsUsed, expiresAt, now),
    env.DB.prepare(
      "DELETE FROM company_discovery_results WHERE cache_key = ?",
    ).bind(cacheKey),
  ];
  results.forEach((result, position) => {
    statements.push(
      env.DB.prepare(
        `INSERT INTO company_discovery_results (
           cache_key, provider_company_id, display_name, website, industry,
           location_name, result_count, position, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        cacheKey,
        result.providerCompanyId,
        result.displayName,
        result.website,
        result.industry,
        result.locationName,
        result.resultCount,
        position,
        now,
      ),
    );
  });
  await env.DB.batch(statements);
}

async function cachedResults(
  env: CompanyDiscoveryEnv,
  cacheKey: string,
  now: number,
): Promise<{ hit: boolean; rows: CompanyDiscoveryResult[]; creditsUsed: number }> {
  const query = await env.DB.prepare(
    `SELECT credits_used FROM company_discovery_queries
     WHERE cache_key = ? AND status = 'ready' AND expires_at > ?`,
  ).bind(cacheKey, now).first<{ credits_used: number }>();
  if (!query) return { hit: false, rows: [], creditsUsed: 0 };
  const rows = await env.DB.prepare(
    `SELECT r.provider_company_id, r.display_name, r.website, r.industry,
            r.location_name, r.result_count,
            (SELECT d.directory_key FROM employer_directory d
             WHERE d.enabled = 1
               AND d.display_name = r.display_name COLLATE NOCASE
             LIMIT 1) AS directory_key
     FROM company_discovery_results r
     WHERE r.cache_key = ?
     ORDER BY r.position`,
  ).bind(cacheKey).all<Record<string, unknown>>();
  return {
    hit: true,
    creditsUsed: Number(query.credits_used ?? 0),
    rows: rows.results.map((row) => ({
      cacheKey,
      providerCompanyId: String(row.provider_company_id),
      displayName: String(row.display_name),
      website: (row.website as string) ?? null,
      industry: (row.industry as string) ?? null,
      locationName: (row.location_name as string) ?? null,
      resultCount: row.result_count === null ? null : Number(row.result_count),
      directoryKey: (row.directory_key as string) ?? null,
      source: "pdl",
    })),
  };
}

export async function autocompleteCompanies(
  env: CompanyDiscoveryEnv,
  rawQuery: unknown,
): Promise<{
  configured: boolean;
  query: string;
  rows: CompanyDiscoveryResult[];
  cached: boolean;
}> {
  const query = cleanInput(rawQuery, "Search", 80);
  if (query.length < 2) {
    throw new CompanyDiscoveryError("Enter at least two characters", 400);
  }
  if (!companyDiscoveryConfigured(env)) {
    return { configured: false, query, rows: [], cached: false };
  }
  const normalized = query.toLocaleLowerCase("en-GB");
  const cacheKey = `pdl:autocomplete:${normalized}`;
  const now = Date.now();
  const cached = await cachedResults(env, cacheKey, now);
  if (cached.hit) {
    return { configured: true, query, rows: cached.rows, cached: true };
  }
  await claimQuery(env, cacheKey, "autocomplete", query, now);
  const limit = 10;
  const url = new URL(PDL_AUTOCOMPLETE_URL);
  url.searchParams.set("field", "company");
  url.searchParams.set("text", query);
  url.searchParams.set("size", String(limit));
  url.searchParams.set("titlecase", "true");
  let results: NormalizedResult[];
  try {
    const payload = await pdlRequest(env, url);
    results = normalizeAutocomplete(payload, limit);
  } catch (error) {
    await releaseQueryClaim(env, cacheKey);
    throw error;
  }
  await cacheResults(
    env,
    cacheKey,
    "autocomplete",
    query,
    results,
    0,
    now + AUTOCOMPLETE_TTL_MS,
    now,
  );
  const stored = await cachedResults(env, cacheKey, now);
  return { configured: true, query, rows: stored.rows, cached: false };
}

export async function searchCompaniesBySector(
  env: CompanyDiscoveryEnv,
  rawSector: unknown,
  rawMaxCredits: unknown,
): Promise<{
  sector: ExternalDiscoverySector;
  rows: CompanyDiscoveryResult[];
  cached: boolean;
  creditsUsed: number;
  dailyLimit: number;
}> {
  if (!companyDiscoveryConfigured(env)) {
    throw new CompanyDiscoveryError("People Data Labs is not configured", 409);
  }
  if (
    typeof rawSector !== "string" ||
    !(EXTERNAL_DISCOVERY_SECTORS as readonly string[]).includes(rawSector)
  ) {
    throw new CompanyDiscoveryError("Select a supported sector", 400);
  }
  const sector = rawSector as ExternalDiscoverySector;
  const limit = companyDiscoveryResultLimit(env);
  if (rawMaxCredits !== limit) {
    throw new CompanyDiscoveryError(
      `Confirm that this search may use up to ${limit} credits`,
      400,
    );
  }
  const cacheKey = `pdl:sector:${sector.toLocaleLowerCase("en-GB")}:${limit}`;
  const now = Date.now();
  const cached = await cachedResults(env, cacheKey, now);
  if (cached.hit) {
    return {
      sector,
      rows: cached.rows,
      cached: true,
      creditsUsed: 0,
      dailyLimit: companyDiscoveryDailyLimit(env),
    };
  }
  await claimQuery(env, cacheKey, "sector", sector, now);
  try {
    await reserveCredits(env, limit, now);
  } catch (error) {
    await releaseQueryClaim(env, cacheKey);
    throw error;
  }
  let results: NormalizedResult[];
  try {
    const should = SECTOR_TERMS[sector].map((term) => ({
      wildcard: { industry_v2: `*${term}*` },
    }));
    const url = new URL(PDL_COMPANY_SEARCH_URL);
    url.searchParams.set(
      "query",
      JSON.stringify({ query: { bool: { should, minimum_should_match: 1 } } }),
    );
    url.searchParams.set("size", String(limit));
    url.searchParams.set("titlecase", "true");
    const payload = await pdlRequest(env, url);
    results = normalizeCompanySearch(payload, limit);
  } catch (error) {
    await releaseCredits(env, limit, Date.now());
    await releaseQueryClaim(env, cacheKey);
    throw error;
  }
  await releaseCredits(env, limit - results.length, Date.now());
  await cacheResults(
    env,
    cacheKey,
    "sector",
    sector,
    results,
    results.length,
    now + SECTOR_TTL_MS,
    now,
  );
  const stored = await cachedResults(env, cacheKey, now);
  return {
    sector,
    rows: stored.rows,
    cached: false,
    creditsUsed: results.length,
    dailyLimit: companyDiscoveryDailyLimit(env),
  };
}

export async function selectCompanyDiscoveryResult(
  env: CompanyDiscoveryEnv,
  actor: string,
  rawCacheKey: unknown,
  rawProviderCompanyId: unknown,
): Promise<
  | { kind: "directory"; directoryKey: string }
  | { kind: "candidate"; candidateId: number; setupUrl: string }
> {
  const cacheKey = cleanInput(rawCacheKey, "Search result", 220);
  const id = cleanInput(rawProviderCompanyId, "Company", 200);
  const row = await env.DB.prepare(
    `SELECT r.provider_company_id, r.display_name, r.website, r.industry,
            r.location_name,
            (SELECT d.directory_key FROM employer_directory d
             WHERE d.enabled = 1
               AND d.display_name = r.display_name COLLATE NOCASE
             LIMIT 1) AS directory_key
     FROM company_discovery_results r
     JOIN company_discovery_queries q ON q.cache_key = r.cache_key
     WHERE r.cache_key = ? AND r.provider_company_id = ? AND q.expires_at > ?`,
  ).bind(cacheKey, id, Date.now()).first<Record<string, unknown>>();
  if (!row) {
    throw new CompanyDiscoveryError("This company result expired; search again", 409);
  }
  if (row.directory_key) {
    return { kind: "directory", directoryKey: String(row.directory_key) };
  }
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO company_discovery_candidates (
       provider, provider_company_id, display_name, website, industry,
       location_name, status, created_at, updated_at, updated_by
     ) VALUES ('pdl', ?, ?, ?, ?, ?, 'needs_feed', ?, ?, ?)
     ON CONFLICT(provider, provider_company_id) DO UPDATE SET
       display_name = excluded.display_name,
       website = excluded.website,
       industry = excluded.industry,
       location_name = excluded.location_name,
       status = 'needs_feed',
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).bind(
    row.provider_company_id,
    row.display_name,
    row.website ?? null,
    row.industry ?? null,
    row.location_name ?? null,
    now,
    now,
    actor.toLowerCase().slice(0, 320),
  ).run();
  const candidateId = await env.DB.prepare(
    `SELECT id FROM company_discovery_candidates
     WHERE provider = 'pdl' AND provider_company_id = ?`,
  ).bind(row.provider_company_id).first<number>("id");
  if (!candidateId) {
    throw new CompanyDiscoveryError("Could not save company candidate", 500);
  }
  return {
    kind: "candidate",
    candidateId,
    setupUrl: `/dashboard/companies/new?candidate=${candidateId}`,
  };
}

export async function getCompanyDiscoveryCandidates(
  env: CompanyDiscoveryEnv,
): Promise<CompanyDiscoveryCandidate[]> {
  const rows = await env.DB.prepare(
    `SELECT candidate.id, candidate.display_name, candidate.website,
            candidate.industry, candidate.location_name,
            CASE WHEN company.name IS NOT NULL OR watchlist.name IS NOT NULL
                 THEN 1 ELSE 0 END AS monitoring
     FROM company_discovery_candidates candidate
     LEFT JOIN companies company
       ON company.display_name = candidate.display_name COLLATE NOCASE
      AND company.archived_at IS NULL
     LEFT JOIN watchlist_pages watchlist
       ON watchlist.display_name = candidate.display_name COLLATE NOCASE
      AND watchlist.archived_at IS NULL
     WHERE candidate.status = 'needs_feed'
     ORDER BY candidate.updated_at DESC
     LIMIT 100`,
  ).all<Record<string, unknown>>();
  return rows.results.map((row) => ({
    id: Number(row.id),
    displayName: String(row.display_name),
    website: (row.website as string) ?? null,
    industry: (row.industry as string) ?? null,
    locationName: (row.location_name as string) ?? null,
    monitoring: Number(row.monitoring) === 1,
  }));
}

export async function getCompanyDiscoveryCandidate(
  env: CompanyDiscoveryEnv,
  id: number,
): Promise<CompanyDiscoveryCandidate | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const row = await env.DB.prepare(
    `SELECT candidate.id, candidate.display_name, candidate.website,
            candidate.industry, candidate.location_name,
            CASE WHEN company.name IS NOT NULL OR watchlist.name IS NOT NULL
                 THEN 1 ELSE 0 END AS monitoring
     FROM company_discovery_candidates candidate
     LEFT JOIN companies company
       ON company.display_name = candidate.display_name COLLATE NOCASE
      AND company.archived_at IS NULL
     LEFT JOIN watchlist_pages watchlist
       ON watchlist.display_name = candidate.display_name COLLATE NOCASE
      AND watchlist.archived_at IS NULL
     WHERE candidate.id = ? AND candidate.status = 'needs_feed'`,
  ).bind(id).first<Record<string, unknown>>();
  return row ? {
    id: Number(row.id),
    displayName: String(row.display_name),
    website: (row.website as string) ?? null,
    industry: (row.industry as string) ?? null,
    locationName: (row.location_name as string) ?? null,
    monitoring: Number(row.monitoring) === 1,
  } : null;
}
