import {
  CATALOG_VERSION,
  COMPANIES,
  PENDING_COMPANIES,
  WATCHLIST_COMPANIES,
  WATCHLIST_VERSION,
  type ContactEmailStatus,
  type CompanyDefinition,
  type Provider,
} from "./companies";
import {
  enrichmentBenchmarkHealth,
  processEnrichmentBenchmark,
  synchronizeEnrichmentBenchmark,
} from "./enrichment-benchmark";
import { fetchJobs, type Job } from "./fetchers";
import {
  hunterVerificationHealth,
  processHunterVerifications,
  synchronizeHunterVerificationQueue,
} from "./hunter-verification";
import { locationMatches, titleMatches } from "./matching";
import {
  ensureTargetLocations,
  type TargetLocation,
} from "./location-preferences";
import {
  lushaVerificationHealth,
  processLushaFirstRound,
  synchronizeLushaFirstRound,
} from "./lusha-first-round";
import {
  lushaIdentityDiscoveryHealth,
  processLushaIdentityDiscovery,
  synchronizeLushaIdentityDiscovery,
} from "./lusha-identity-discovery";
import {
  contactVerificationHealth,
  handleOutreachRequest,
  outreachHealth,
  processBulkContactVerifications,
  processDueFollowUps,
  processDueOutreach,
  prepareAlertOutreach,
  reconcileFollowUpSendUnknown,
  synchronizeContactVerificationQueue,
  type PreparedAlertOutreach,
  type OutreachEnv,
} from "./outreach";
import {
  COVERAGE_CONFIRMATION_COUNT,
  OBSERVATION_RETENTION_MS,
  OUTBOX_MAX_ATTEMPTS,
  assessFeedCoverage,
  assessWatchlistCoverage,
  nextOutboxAttemptAt,
  observationDecision,
} from "./reliability";
import { handleDashboardRequest } from "./dashboard/handler";
import { processContactEnrichmentJobs } from "./contact-enrichment";
import { synchronizeEmployerDirectory } from "./employer-directory";

type RuntimeEnv = Env & OutreachEnv & {
  readonly TELEGRAM_BOT_TOKEN: string;
  readonly TELEGRAM_CHAT_ID: string;
  readonly HUNTER_API_KEY: string;
  readonly HUNTER_MAX_PER_INVOCATION: string;
  readonly BETTERCONTACT_API_KEY: string;
  readonly FULLENRICH_API_KEY: string;
  readonly ENRICHMENT_BENCHMARK_MAX_PER_INVOCATION: string;
  readonly CONTACT_ENRICHMENT_MAX_PER_INVOCATION: string;
  readonly CONTACT_ENRICHMENT_DAILY_LIMIT: string;
  readonly STARTER_CATALOG_MODE: string;
};

interface CompanyRow {
  name: string;
  display_name: string | null;
  provider: Provider;
  identifier: string;
  contact_name: string | null;
  contact_title: string | null;
  contact_email: string | null;
  contact_email_status: ContactEmailStatus | null;
  consecutive_failures: number;
  coverage_baseline_count: number | null;
  coverage_suspicious_count: number;
}

interface SeenJobRow {
  job_id: string;
}

interface WatchlistRow {
  name: string;
  url: string;
  content_hash: string | null;
  consecutive_failures: number;
  coverage_baseline_size: number | null;
  coverage_suspicious_count: number;
}

interface AlertOutboxRow extends CompanyRow {
  outbox_id: number;
  job_id: string;
  job_title: string;
  job_location: string | null;
  job_url: string;
  attempts: number;
}

interface FailureGroup {
  provider: string;
  last_error: string | null;
  count: number;
}

interface CompanyCheckResult {
  jobsObserved: number;
  titleMatches: number;
  locationMatches: number;
  alertsQueued: number;
}

interface WatchlistCheckResult {
  checked: boolean;
  failed: boolean;
}

export const FEED_HEALTH_TELEGRAM_MODE = "codex-monitor-only" as const;
export const CAREER_PAGE_CHANGE_TELEGRAM_MODE =
  "codex-monitor-only" as const;
export const DAILY_COVERAGE_TELEGRAM_MODE = "codex-monitor-only" as const;

const PAGINATED_PROVIDERS = new Set<Provider>([
  "icims",
  "oracle",
  "phenom",
  "radancy",
  "rippling",
  "rippling_careers",
  "smartrecruiters",
  "successfactors",
  "teamtailor",
  "workday",
]);
const HOURLY_SCHEDULE_VERSION = "hourly-v3";
const OUTBOX_LEASE_MS = 5 * 60_000;
const OUTBOX_BATCH_SIZE = 5;
export const WATCHLIST_INTERVAL_MS = 60 * 60_000;
export const WATCHLIST_FAILURE_RETRY_MS = 60 * 60_000;

function minutes(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive minute value: ${value}`);
  }
  return parsed * 60_000;
}

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer value: ${value}`);
  }
  return parsed;
}

function publicBaseUrlForUserAgent(env: RuntimeEnv): string | null {
  const raw = env.PUBLIC_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function jobRadarUserAgent(env: RuntimeEnv): string {
  const publicBaseUrl = publicBaseUrlForUserAgent(env);
  return publicBaseUrl
    ? `Mozilla/5.0 (compatible; JobRadar/3.0; +${publicBaseUrl})`
    : "Mozilla/5.0 (compatible; JobRadar/3.0)";
}

function log(
  level: "error" | "info",
  event: string,
  details: Record<string, unknown> = {},
): void {
  const entry = JSON.stringify({ event, ...details });
  if (level === "error") {
    console.error(entry);
  } else {
    console.log(entry);
  }
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatFailureGroupLines(
  groups: readonly FailureGroup[],
): string[] {
  if (groups.length === 0) {
    return [];
  }
  return [
    "Failure groups:",
    ...groups.map((group) => {
      const provider = group.provider.replace(/_/g, " ");
      const error = group.last_error || "Unknown upstream error";
      return `• ${provider} (${group.count}): ${error}`;
    }),
  ];
}

function companyFromRow(row: CompanyRow): CompanyDefinition {
  return {
    name: row.name,
    displayName: row.display_name ?? row.name,
    provider: row.provider,
    identifier: row.identifier,
    ...(row.contact_name ? { contactName: row.contact_name } : {}),
    ...(row.contact_title ? { contactTitle: row.contact_title } : {}),
    ...(row.contact_email ? { contactEmail: row.contact_email } : {}),
    ...(row.contact_email_status
      ? { contactEmailStatus: row.contact_email_status }
      : {}),
  };
}

export function staggerCompanies(
  companies: readonly CompanyDefinition[],
): CompanyDefinition[] {
  function roundRobin(
    selectedCompanies: readonly CompanyDefinition[],
  ): CompanyDefinition[] {
    const byProvider = new Map<Provider, CompanyDefinition[]>();
    for (const company of selectedCompanies) {
      const providerCompanies = byProvider.get(company.provider) ?? [];
      providerCompanies.push(company);
      byProvider.set(company.provider, providerCompanies);
    }

    const ordered: CompanyDefinition[] = [];
    let remaining = selectedCompanies.length;
    while (remaining > 0) {
      for (const providerCompanies of byProvider.values()) {
        const company = providerCompanies.shift();
        if (company) {
          ordered.push(company);
          remaining -= 1;
        }
      }
    }
    return ordered;
  }

  const paginated = roundRobin(
    companies.filter((company) => PAGINATED_PROVIDERS.has(company.provider)),
  );
  const standard = roundRobin(
    companies.filter((company) => !PAGINATED_PROVIDERS.has(company.provider)),
  );
  const staggered: CompanyDefinition[] = [];
  while (standard.length > 0) {
    const paginatedCompany = paginated.shift();
    if (paginatedCompany) {
      staggered.push(paginatedCompany);
    }
    staggered.push(...standard.splice(0, 3));
  }
  staggered.push(...paginated);
  return staggered;
}

export function staggerOffset(
  index: number,
  companiesPerInvocation: number,
): number {
  return Math.floor(index / companiesPerInvocation) * 60_000;
}

async function sendTelegram(
  env: RuntimeEnv,
  text: string,
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    throw new Error("Telegram secrets are not configured");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: false,
      }),
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Telegram delivery failed with HTTP ${response.status}`);
  }
  await response.body?.cancel();
}

export function formatAlert(
  company: CompanyDefinition,
  job: Job,
  outreach: PreparedAlertOutreach | null = null,
): string {
  const companyLabel = company.displayName ?? company.name;
  const lines = [
    `🔔 <b>New role at ${escapeHtml(companyLabel)}</b>`,
    escapeHtml(job.title),
    ...(job.location ? [`📍 ${escapeHtml(job.location)}`] : []),
    escapeHtml(job.url),
  ];
  if (outreach) {
    lines.push(
      "",
      `👤 Known contact: <b>${escapeHtml(outreach.contactName)}</b> — ${escapeHtml(outreach.contactTitle)}`,
    );
    if (outreach.contactEmail) {
      lines.push(`📧 Verified work email: ${escapeHtml(outreach.contactEmail)}`);
    }
    if (outreach.reviewUrl) {
      lines.push(
        "",
        "✉️ <b>Outreach draft ready for review</b>",
        `<a href="${escapeHtml(outreach.reviewUrl)}">Review, approve or reject draft</a>`,
      );
    }
  }
  return lines.join("\n");
}

export async function synchronizeCatalog(
  env: RuntimeEnv,
  now: number,
): Promise<void> {
  const mode = env.STARTER_CATALOG_MODE === "directory" ? "directory" : "all";
  const synchronizationVersion = `${CATALOG_VERSION}|${mode}`;
  const version = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("catalog_version")
    .first<string>("value");
  if (version === synchronizationVersion) {
    return;
  }

  const statements: D1PreparedStatement[] = [];

  const companiesPerInvocation = positiveInteger(
    env.MAX_COMPANIES_PER_INVOCATION,
  );
  for (const [index, company] of (mode === "all"
    ? staggerCompanies(COMPANIES)
    : []).entries()) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO companies (
          name, display_name, provider, identifier, contact_name, contact_title,
          contact_email, contact_email_status, enabled, next_check_at,
          source_origin, dashboard_managed, seed_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'seed', 0, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          display_name = excluded.display_name,
          provider = excluded.provider,
          identifier = excluded.identifier,
          contact_name = CASE
            WHEN excluded.contact_email IS NULL
              AND companies.contact_email_status IN ('valid', 'user_verified')
              THEN companies.contact_name
            ELSE excluded.contact_name
          END,
          contact_title = CASE
            WHEN excluded.contact_email IS NULL
              AND companies.contact_email_status IN ('valid', 'user_verified')
              THEN companies.contact_title
            ELSE excluded.contact_title
          END,
          contact_email = CASE
            WHEN excluded.contact_email IS NULL
              AND companies.contact_email_status IN ('valid', 'user_verified')
              THEN companies.contact_email
            ELSE excluded.contact_email
          END,
          contact_email_status = CASE
            WHEN excluded.contact_email IS NULL
              AND companies.contact_email_status IN ('valid', 'user_verified')
              THEN companies.contact_email_status
            WHEN companies.contact_email_status IN ('valid', 'user_verified')
              AND companies.contact_email = excluded.contact_email
              AND COALESCE(excluded.contact_email_status, '') <> 'user_verified'
              THEN companies.contact_email_status
            ELSE excluded.contact_email_status
          END,
          enabled = 1,
          archived_at = NULL,
          seed_version = excluded.seed_version,
          updated_at = excluded.updated_at
        WHERE companies.dashboard_managed = 0`,
      ).bind(
        company.name,
        company.displayName ?? company.name,
        company.provider,
        company.identifier,
        company.contactName ?? null,
        company.contactTitle ?? null,
        company.contactEmail ?? null,
        company.contactEmailStatus ?? null,
        now + staggerOffset(index, companiesPerInvocation),
        CATALOG_VERSION,
        now,
        now,
      ),
    );
  }

  if (mode === "all") {
    statements.push(env.DB.prepare(
      `UPDATE companies
       SET enabled = 0, archived_at = COALESCE(archived_at, ?),
           updated_at = ?, revision = revision + 1
       WHERE source_origin = 'seed' AND dashboard_managed = 0
         AND COALESCE(seed_version, '') <> ?`,
    ).bind(now, now, CATALOG_VERSION));
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`,
    ).bind("catalog_version", synchronizationVersion, now),
  );

  await env.DB.batch(statements);
  log("info", "catalog_synchronized", {
    version: CATALOG_VERSION,
    companies: mode === "all" ? COMPANIES.length : 0,
    mode,
  });
}

export async function synchronizeWatchlist(
  env: RuntimeEnv,
  now: number,
): Promise<void> {
  const mode = env.STARTER_CATALOG_MODE === "directory" ? "directory" : "all";
  const synchronizationVersion = `${WATCHLIST_VERSION}|${mode}`;
  const version = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("watchlist_version")
    .first<string>("value");
  if (version === synchronizationVersion) {
    return;
  }

  const statements: D1PreparedStatement[] = [];
  for (const [index, company] of (mode === "all"
    ? WATCHLIST_COMPANIES
    : []).entries()) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO watchlist_pages (
          name, display_name, url, contact_name, contact_title, contact_email,
          contact_email_status, enabled, next_check_at, source_origin,
          dashboard_managed, seed_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'seed', 0, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          display_name = excluded.display_name,
          url = excluded.url,
          contact_name = excluded.contact_name,
          contact_title = excluded.contact_title,
          contact_email = excluded.contact_email,
          contact_email_status = excluded.contact_email_status,
          enabled = 1,
          next_check_at = excluded.next_check_at,
          archived_at = NULL,
          seed_version = excluded.seed_version,
          updated_at = excluded.updated_at
        WHERE watchlist_pages.dashboard_managed = 0`,
      ).bind(
        company.name,
        company.name,
        company.url,
        company.contactName ?? null,
        company.contactTitle ?? null,
        company.contactEmail ?? null,
        company.contactEmailStatus ?? null,
        now + index * 60_000,
        WATCHLIST_VERSION,
        now,
        now,
      ),
    );
  }
  if (mode === "all") {
    statements.push(env.DB.prepare(
      `UPDATE watchlist_pages
       SET enabled = 0, archived_at = COALESCE(archived_at, ?),
           updated_at = ?, revision = revision + 1
       WHERE source_origin = 'seed' AND dashboard_managed = 0
         AND COALESCE(seed_version, '') <> ?`,
    ).bind(now, now, WATCHLIST_VERSION));
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`,
    ).bind("watchlist_version", synchronizationVersion, now),
  );
  await env.DB.batch(statements);
  log("info", "watchlist_synchronized", {
    version: WATCHLIST_VERSION,
    companies: mode === "all" ? WATCHLIST_COMPANIES.length : 0,
    mode,
  });
}

async function rescheduleHourlyOnce(
  env: RuntimeEnv,
  now: number,
): Promise<void> {
  const version = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("schedule_version")
    .first<string>("value");
  if (version === HOURLY_SCHEDULE_VERSION) {
    return;
  }

  const companiesPerInvocation = positiveInteger(
    env.MAX_COMPANIES_PER_INVOCATION,
  );
  const activeRows = await env.DB.prepare(
    `SELECT name, provider, identifier
     FROM companies
     WHERE enabled = 1 AND archived_at IS NULL`,
  ).all<{ name: string; provider: Provider; identifier: string }>();
  const activeCompanies = activeRows.results.map((row) => ({
    name: row.name,
    provider: row.provider,
    identifier: row.identifier,
  }));
  const statements = staggerCompanies(activeCompanies).map((company, index) =>
    env.DB.prepare(
      "UPDATE companies SET next_check_at = ? WHERE name = ? AND enabled = 1",
    ).bind(
      now + staggerOffset(index, companiesPerInvocation),
      company.name,
    ),
  );

  for (let start = 0; start < statements.length; start += 50) {
    await env.DB.batch(statements.slice(start, start + 50));
  }
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  )
    .bind("schedule_version", HOURLY_SCHEDULE_VERSION, now)
    .run();
  log("info", "schedule_resynchronized", {
    version: HOURLY_SCHEDULE_VERSION,
    companies: activeCompanies.length,
    companiesPerInvocation,
  });
}

async function sendCanaryIfRequested(
  env: RuntimeEnv,
  now: number,
): Promise<boolean> {
  const requested = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("send_canary")
    .first<string>("value");
  if (requested !== "1") {
    return false;
  }

  await sendTelegram(
    env,
    "✅ <b>Cloudflare Job Radar canary successful</b>",
  );
  await env.DB.prepare(
    `UPDATE settings SET value = ?, updated_at = ? WHERE key = ?`,
  )
    .bind("0", now, "send_canary")
    .run();
  log("info", "canary_delivered");
  return true;
}

export function normalizeCareerPage(html: string, baseUrl: string): string {
  const withoutVolatileBlocks = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style|svg|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    );
  const relevantLinks = [...withoutVolatileBlocks.matchAll(
    /href=["']([^"']+)["']/gi,
  )]
    .map((match) => match[1])
    .filter((href): href is string => Boolean(href))
    .map((href) => {
      try {
        const url = new URL(href, baseUrl);
        url.hash = "";
        url.search = "";
        return url.toString();
      } catch {
        return "";
      }
    })
    .filter((url) => /career|job|position|opening|vacanc|apply/i.test(url));
  const text = withoutVolatileBlocks
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\b[0-9a-f]{32}\b(?=\s*$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${text}\n${[...new Set(relevantLinks)].sort().join("\n")}`;
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function claimDueWatchlistPage(
  env: RuntimeEnv,
  now: number,
): Promise<WatchlistRow | null> {
  return env.DB.prepare(
    `UPDATE watchlist_pages
     SET next_check_at = ?, last_checked_at = ?
     WHERE name = (
       SELECT name
       FROM watchlist_pages
       WHERE enabled = 1 AND next_check_at <= ?
       ORDER BY next_check_at ASC
       LIMIT 1
     )
     RETURNING name, url, content_hash, consecutive_failures,
       coverage_baseline_size, coverage_suspicious_count`,
  )
    .bind(now + WATCHLIST_FAILURE_RETRY_MS, now, now)
    .first<WatchlistRow>();
}

async function checkDueWatchlistPage(
  env: RuntimeEnv,
  now: number,
): Promise<WatchlistCheckResult> {
  const page = await claimDueWatchlistPage(env, now);
  if (!page) {
    return { checked: false, failed: false };
  }

  try {
    const response = await fetch(page.url, {
      headers: {
        "User-Agent": jobRadarUserAgent(env),
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        `HTTP ${response.status} from ${new URL(page.url).hostname}`,
      );
    }
    const normalizedContent = normalizeCareerPage(
      await response.text(),
      page.url,
    );
    const contentHash = await sha256(normalizedContent);
    await recordCoverageAssessment(
      env,
      "watchlist",
      page.name,
      page.coverage_baseline_size,
      page.coverage_suspicious_count,
      normalizedContent.length,
      now,
    );
    const changed =
      page.content_hash !== null && page.content_hash !== contentHash;
    await env.DB.prepare(
      `UPDATE watchlist_pages
       SET content_hash = ?, next_check_at = ?,
           last_changed_at = CASE WHEN ? = 1 THEN ? ELSE last_changed_at END,
           last_error = NULL, consecutive_failures = 0
       WHERE name = ?`,
    )
      .bind(
        contentHash,
        now + WATCHLIST_INTERVAL_MS,
        changed ? 1 : 0,
        now,
        page.name,
      )
      .run();
    if (page.consecutive_failures > 0) {
      log("info", "watchlist_page_recovered", {
        company: page.name,
        failures: page.consecutive_failures,
      });
    }
    log("info", "watchlist_page_checked", {
      company: page.name,
      changed,
      baselineCreated: page.content_hash === null,
    });
    return { checked: true, failed: false };
  } catch (error) {
    const message = errorMessage(error);
    await env.DB.prepare(
      `UPDATE watchlist_pages
       SET next_check_at = ?, last_error = ?,
           consecutive_failures = consecutive_failures + 1
       WHERE name = ?`,
    )
      .bind(now + WATCHLIST_FAILURE_RETRY_MS, message, page.name)
      .run();
    log("error", "watchlist_page_failed", {
      company: page.name,
      error: message,
    });
    return { checked: true, failed: true };
  }
}

async function claimDueCompany(
  env: RuntimeEnv,
  now: number,
  excludePaginatedProviders: boolean,
): Promise<CompanyRow | null> {
  const claimUntil = now + minutes(env.CLAIM_TIMEOUT_MINUTES);
  return env.DB.prepare(
    `UPDATE companies
     SET next_check_at = ?, last_checked_at = ?
     WHERE name = (
       SELECT name
       FROM companies AS candidate
       WHERE enabled = 1
         AND next_check_at <= ?
         AND (
           ? = 0 OR provider NOT IN (
             'icims', 'oracle', 'phenom', 'rippling', 'rippling_careers',
             'smartrecruiters', 'successfactors', 'teamtailor', 'workday'
           )
         )
       ORDER BY next_check_at ASC
       LIMIT 1
     )
     RETURNING name, display_name, provider, identifier, contact_name, contact_title,
       contact_email, contact_email_status, consecutive_failures,
       coverage_baseline_count, coverage_suspicious_count`,
  )
    .bind(claimUntil, now, now, excludePaginatedProviders ? 1 : 0)
    .first<CompanyRow>();
}

async function jobIdsFromQuery(
  env: RuntimeEnv,
  company: string,
  table: "seen_jobs" | "alert_outbox" | "job_suppressions",
): Promise<Set<string>> {
  const result = await env.DB.prepare(
    `SELECT job_id FROM ${table} WHERE company = ?`,
  )
    .bind(company)
    .all<SeenJobRow>();
  return new Set(result.results.map((row) => row.job_id));
}

async function recordCoverageAssessment(
  env: RuntimeEnv,
  sourceType: "company" | "watchlist",
  sourceName: string,
  baseline: number | null,
  suspiciousCount: number,
  observed: number,
  now: number,
): Promise<void> {
  const assessment =
    sourceType === "company"
      ? assessFeedCoverage(baseline, observed)
      : assessWatchlistCoverage(baseline, observed);
  const table = sourceType === "company" ? "companies" : "watchlist_pages";
  const baselineColumn =
    sourceType === "company"
      ? "coverage_baseline_count"
      : "coverage_baseline_size";

  if (assessment.suspicious && assessment.reason && baseline !== null) {
    const nextCount = suspiciousCount + 1;
    await env.DB.prepare(
      `UPDATE ${table}
       SET coverage_suspicious_count = ?
       WHERE name = ?`,
    )
      .bind(nextCount, sourceName)
      .run();
    if (nextCount >= COVERAGE_CONFIRMATION_COUNT) {
      await env.DB.prepare(
        `INSERT INTO coverage_incidents (
          source_type, source_name, status, reason, baseline_count,
          observed_count, consecutive_count, first_detected_at,
          last_detected_at, resolved_at
        ) VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(source_type, source_name) DO UPDATE SET
          status = 'open',
          reason = excluded.reason,
          baseline_count = excluded.baseline_count,
          observed_count = excluded.observed_count,
          consecutive_count = excluded.consecutive_count,
          first_detected_at = CASE
            WHEN coverage_incidents.status = 'open'
              THEN coverage_incidents.first_detected_at
            ELSE excluded.first_detected_at
          END,
          last_detected_at = excluded.last_detected_at,
          resolved_at = NULL`,
      )
        .bind(
          sourceType,
          sourceName,
          assessment.reason,
          baseline,
          observed,
          nextCount,
          now,
          now,
        )
        .run();
      if (nextCount === COVERAGE_CONFIRMATION_COUNT) {
        log("error", "silent_coverage_loss_detected", {
          sourceType,
          sourceName,
          baseline,
          observed,
          reason: assessment.reason,
        });
      }
    }
    return;
  }

  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE ${table}
       SET ${baselineColumn} = ?, coverage_suspicious_count = 0
       WHERE name = ?`,
    ).bind(observed, sourceName),
    env.DB.prepare(
      `UPDATE coverage_incidents
       SET status = 'resolved', resolved_at = ?, last_detected_at = ?
       WHERE source_type = ? AND source_name = ? AND status = 'open'`,
    ).bind(now, now, sourceType, sourceName),
  ]);
  if ((result[1]?.meta.changes ?? 0) > 0) {
    log("info", "silent_coverage_loss_resolved", {
      sourceType,
      sourceName,
      observed,
    });
  }
}

async function recordJobObservations(
  env: RuntimeEnv,
  company: CompanyDefinition,
  jobs: readonly Job[],
  deliveredIds: ReadonlySet<string>,
  queuedIds: Set<string>,
  targetLocations: readonly TargetLocation[],
  now: number,
): Promise<number> {
  const statements: D1PreparedStatement[] = [];
  let queued = 0;
  const suppressions = await jobIdsFromQuery(
    env,
    company.name,
    "job_suppressions",
  );

  for (const job of jobs) {
    if (!job.id) {
      continue;
    }
    const titleAccepted = titleMatches(job.title);
    const locationAccepted =
      titleAccepted && locationMatches(job.location, targetLocations);
    const delivered = deliveredIds.has(job.id);
    const queuedAlready = queuedIds.has(job.id);
    const suppressed = suppressions.has(job.id);
    const observation = suppressed
      ? {
          decision: "baseline_suppressed" as const,
          reason: "present_when_monitoring_enabled",
        }
      : observationDecision(titleAccepted, locationAccepted, delivered);

    if (suppressed) {
      statements.push(
        env.DB.prepare(
          `UPDATE job_suppressions
           SET title = ?, location = ?, url = ?, last_observed_at = ?
           WHERE company = ? AND job_id = ?`,
        ).bind(
          job.title,
          job.location ?? null,
          job.url,
          now,
          company.name,
          job.id,
        ),
      );
    }

    if (observation.decision === "alert_queued" && !queuedAlready) {
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO alert_outbox (
            company, job_id, title, location, url, status, attempts,
            next_attempt_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
        ).bind(
          company.name,
          job.id,
          job.title,
          job.location ?? null,
          job.url,
          now,
          now,
          now,
        ),
      );
      queuedIds.add(job.id);
      queued += 1;
    }

    statements.push(
      env.DB.prepare(
        `INSERT INTO job_observations (
          company, job_id, title, location, url, decision, reason,
          first_observed_at, last_observed_at, alerted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company, job_id) DO UPDATE SET
          title = excluded.title,
          location = excluded.location,
          url = excluded.url,
          decision = CASE
            WHEN job_observations.decision = 'alerted' THEN 'alerted'
            ELSE excluded.decision
          END,
          reason = CASE
            WHEN job_observations.decision = 'alerted' THEN NULL
            ELSE excluded.reason
          END,
          last_observed_at = excluded.last_observed_at,
          alerted_at = COALESCE(job_observations.alerted_at, excluded.alerted_at)`,
      ).bind(
        company.name,
        job.id,
        job.title,
        job.location ?? null,
        job.url,
        observation.decision,
        observation.reason,
        now,
        now,
        observation.decision === "alerted" ? now : null,
      ),
    );
  }

  for (let start = 0; start < statements.length; start += 50) {
    await env.DB.batch(statements.slice(start, start + 50));
  }
  return queued;
}

async function claimDueAlert(
  env: RuntimeEnv,
  now: number,
): Promise<AlertOutboxRow | null> {
  const due = await env.DB.prepare(
    `SELECT id
     FROM alert_outbox
     WHERE status IN ('pending', 'processing') AND next_attempt_at <= ?
     ORDER BY next_attempt_at ASC, id ASC
     LIMIT 1`,
  )
    .bind(now)
    .first<{ id: number }>();
  if (!due) {
    return null;
  }

  const claim = await env.DB.prepare(
    `UPDATE alert_outbox
     SET status = 'processing', attempts = attempts + 1,
         next_attempt_at = ?, updated_at = ?
     WHERE id = ? AND status IN ('pending', 'processing')
       AND next_attempt_at <= ?`,
  )
    .bind(now + OUTBOX_LEASE_MS, now, due.id, now)
    .run();
  if ((claim.meta.changes ?? 0) === 0) {
    return null;
  }

  return env.DB.prepare(
    `SELECT
       o.id AS outbox_id, o.job_id, o.title AS job_title,
       o.location AS job_location, o.url AS job_url, o.attempts,
       c.name, c.display_name, c.provider, c.identifier, c.contact_name, c.contact_title,
       c.contact_email, c.contact_email_status, c.consecutive_failures,
       c.coverage_baseline_count, c.coverage_suspicious_count
     FROM alert_outbox AS o
     JOIN companies AS c ON c.name = o.company
     WHERE o.id = ?`,
  )
    .bind(due.id)
    .first<AlertOutboxRow>();
}

async function deliverAlertOutbox(
  env: RuntimeEnv,
  now: number,
): Promise<number> {
  let delivered = 0;
  for (let index = 0; index < OUTBOX_BATCH_SIZE; index += 1) {
    const row = await claimDueAlert(env, now);
    if (!row) {
      break;
    }
    const company = companyFromRow(row);
    const job: Job = {
      id: row.job_id,
      title: row.job_title,
      url: row.job_url,
      ...(row.job_location ? { location: row.job_location } : {}),
    };

    try {
      let outreach: PreparedAlertOutreach | null = null;
      try {
        outreach = await prepareAlertOutreach(env, company, job, now);
      } catch (error) {
        log("error", "alert_outreach_preparation_failed", {
          company: company.name,
          title: job.title,
          error: errorMessage(error),
        });
        if (company.contactName && company.contactTitle) {
          outreach = {
            contactName: company.contactName,
            contactTitle: company.contactTitle,
          };
        }
      }
      await sendTelegram(env, formatAlert(company, job, outreach));
      await env.DB.batch([
        env.DB.prepare(
          `INSERT OR IGNORE INTO seen_jobs
           (company, job_id, title, url, alerted_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).bind(
          company.name,
          job.id,
          job.title,
          job.url,
          now,
        ),
        env.DB.prepare(
          `UPDATE alert_outbox
           SET status = 'delivered', delivered_at = ?, updated_at = ?,
               last_error = NULL
           WHERE id = ?`,
        ).bind(now, now, row.outbox_id),
        env.DB.prepare(
          `UPDATE job_observations
           SET decision = 'alerted', reason = NULL, alerted_at = ?,
               last_observed_at = ?
           WHERE company = ? AND job_id = ?`,
        ).bind(now, now, company.name, job.id),
      ]);
      delivered += 1;
      log("info", "alert_delivered", {
        company: company.name,
        title: job.title,
        attempts: row.attempts,
      });
    } catch (error) {
      const message = errorMessage(error);
      const deadLetter = row.attempts >= OUTBOX_MAX_ATTEMPTS;
      await env.DB.prepare(
        `UPDATE alert_outbox
         SET status = ?, next_attempt_at = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(
          deadLetter ? "dead_letter" : "pending",
          deadLetter
            ? now
            : nextOutboxAttemptAt(now, row.attempts),
          message,
          now,
          row.outbox_id,
        )
        .run();
      log("error", deadLetter ? "alert_dead_lettered" : "alert_retry_scheduled", {
        company: company.name,
        title: job.title,
        attempts: row.attempts,
        error: message,
      });
    }
  }
  return delivered;
}

async function pruneOldObservations(
  env: RuntimeEnv,
  now: number,
): Promise<void> {
  const lastPruned = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("last_observation_prune")
    .first<string>("value");
  if (lastPruned && now - Number(lastPruned) < 24 * 60 * 60_000) {
    return;
  }
  const result = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM job_observations WHERE last_observed_at < ?",
    ).bind(now - OBSERVATION_RETENTION_MS),
    env.DB.prepare(
      "DELETE FROM job_suppressions WHERE last_observed_at < ?",
    ).bind(now - OBSERVATION_RETENTION_MS),
    env.DB.prepare(
      `DELETE FROM alert_outbox
       WHERE status = 'cancelled' AND updated_at < ?
         AND NOT EXISTS (
           SELECT 1 FROM job_observations
           WHERE job_observations.company = alert_outbox.company
             AND job_observations.job_id = alert_outbox.job_id
         )`,
    ).bind(now - OBSERVATION_RETENTION_MS),
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value, updated_at = excluded.updated_at`,
    ).bind("last_observation_prune", String(now), now),
  ]);
  log("info", "old_observations_pruned", {
    deleted: result[0]?.meta.changes ?? 0,
    suppressionsDeleted: result[1]?.meta.changes ?? 0,
    cancelledAlertsDeleted: result[2]?.meta.changes ?? 0,
  });
}

async function processCompany(
  env: RuntimeEnv,
  row: CompanyRow,
  targetLocations: readonly TargetLocation[],
  now: number,
): Promise<CompanyCheckResult> {
  const company = companyFromRow(row);
  const jobs = await fetchJobs(company);
  const titleMatchesOnly = jobs.filter((job) => titleMatches(job.title));
  const matches = titleMatchesOnly.filter((job) =>
    locationMatches(job.location, targetLocations),
  );
  const [deliveredIds, queuedIds] = await Promise.all([
    jobIdsFromQuery(env, company.name, "seen_jobs"),
    jobIdsFromQuery(env, company.name, "alert_outbox"),
  ]);
  const alertsQueued = await recordJobObservations(
    env,
    company,
    jobs,
    deliveredIds,
    queuedIds,
    targetLocations,
    now,
  );
  await recordCoverageAssessment(
    env,
    "company",
    company.name,
    row.coverage_baseline_count,
    row.coverage_suspicious_count,
    jobs.length,
    now,
  );

  await env.DB.prepare(
    `UPDATE companies
     SET next_check_at = ?, last_success_at = ?, last_error = NULL,
         consecutive_failures = 0
     WHERE name = ?`,
  )
    .bind(
      now + minutes(env.CHECK_INTERVAL_MINUTES),
      now,
      company.name,
    )
    .run();

  if (row.consecutive_failures > 0) {
    log("info", "company_feed_recovered", {
      company: company.name,
      failures: row.consecutive_failures,
    });
  }

  log("info", "company_checked", {
    company: company.name,
    jobs: jobs.length,
    matches: matches.length,
    locationExcluded: titleMatchesOnly.length - matches.length,
    alertsQueued,
  });
  return {
    jobsObserved: jobs.length,
    titleMatches: titleMatchesOnly.length,
    locationMatches: matches.length,
    alertsQueued,
  };
}

async function recordFailure(
  env: RuntimeEnv,
  company: string,
  now: number,
  error: unknown,
): Promise<void> {
  const message = errorMessage(error);
  await env.DB.prepare(
    `UPDATE companies
     SET next_check_at = ?, last_error = ?,
         consecutive_failures = consecutive_failures + 1
     WHERE name = ?`,
  )
    .bind(
      now + minutes(env.FAILURE_RETRY_MINUTES),
      message,
      company,
    )
    .run();
  log("error", "company_check_failed", { company, error: message });
}

async function sendDailyCoverageSummary(
  env: RuntimeEnv,
  now: number,
): Promise<void> {
  const lastSent = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("last_daily_summary")
    .first<string>("value");
  if (lastSent && now - Number(lastSent) < 24 * 60 * 60_000) {
    return;
  }

  const [
    activeCompanies,
    activeWatchlist,
    healthy,
    failing,
    neverChecked,
    watchlistFailing,
    failureGroups,
  ] =
    await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM companies
       WHERE enabled = 1 AND archived_at IS NULL`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM watchlist_pages
       WHERE enabled = 1 AND archived_at IS NULL`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM companies
       WHERE enabled = 1 AND last_success_at >= ?`,
    )
      .bind(now - 6 * 60 * 60_000)
      .first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM companies
       WHERE enabled = 1 AND consecutive_failures > 0`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM companies
       WHERE enabled = 1 AND last_checked_at IS NULL`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM watchlist_pages
       WHERE enabled = 1 AND consecutive_failures > 0`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT provider, last_error, COUNT(*) AS count
       FROM companies
       WHERE enabled = 1 AND consecutive_failures > 0
       GROUP BY provider, last_error
       ORDER BY count DESC, provider ASC
       LIMIT 5`,
    ).all<FailureGroup>(),
  ]);

  await sendTelegram(
    env,
    [
      "📊 <b>Job Radar daily coverage</b>",
      `Healthy in last 6h: ${healthy ?? 0}/${activeCompanies ?? 0}`,
      `Currently failing: ${failing ?? 0}`,
      `Awaiting first check: ${neverChecked ?? 0}`,
      `Career pages on hourly watch: ${activeWatchlist ?? 0}`,
      `Watch pages currently failing: ${watchlistFailing ?? 0}`,
      `Permanently pending: ${PENDING_COMPANIES.length}`,
      ...formatFailureGroupLines(failureGroups.results).map(escapeHtml),
    ].join("\n"),
  );
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  )
    .bind("last_daily_summary", String(now), now)
    .run();
}

export async function runScheduled(
  env: RuntimeEnv,
  scheduledTime = Date.now(),
): Promise<void> {
  const startedAt = Date.now();
  const run = await env.DB.prepare(
    `INSERT INTO scheduled_runs (scheduled_at, started_at, status)
     VALUES (?, ?, 'running')
     RETURNING id`,
  )
    .bind(scheduledTime, startedAt)
    .first<{ id: number }>();
  if (!run) throw new Error("Could not create scheduled-run record");

  let companiesChecked = 0;
  let companyFailures = 0;
  let jobsObserved = 0;
  let titleMatchesCount = 0;
  let locationMatchesCount = 0;
  let alertsQueued = 0;
  let alertsDelivered = 0;
  let watchlistResult: WatchlistCheckResult = {
    checked: false,
    failed: false,
  };

  const finishRun = async (
    status: "succeeded" | "partial_failure" | "failed",
    error?: unknown,
  ): Promise<void> => {
    const completedAt = Date.now();
    await env.DB.prepare(
      `UPDATE scheduled_runs
       SET completed_at = ?, status = ?, companies_checked = ?,
           watchlist_pages_checked = ?, jobs_observed = ?, title_matches = ?,
           location_matches = ?, alerts_queued = ?, alerts_delivered = ?,
           company_failures = ?, duration_ms = ?, last_error = ?
       WHERE id = ?`,
    )
      .bind(
        completedAt,
        status,
        companiesChecked,
        watchlistResult.checked ? 1 : 0,
        jobsObserved,
        titleMatchesCount,
        locationMatchesCount,
        alertsQueued,
        alertsDelivered,
        companyFailures + (watchlistResult.failed ? 1 : 0),
        completedAt - startedAt,
        error === undefined ? null : errorMessage(error),
        run.id,
      )
      .run();
  };

  try {
    await synchronizeCatalog(env, scheduledTime);
    await synchronizeWatchlist(env, scheduledTime);
    await synchronizeEmployerDirectory(env, scheduledTime);
    const targetLocations = await ensureTargetLocations(env, scheduledTime);
    await synchronizeContactVerificationQueue(env, scheduledTime);
    await synchronizeLushaFirstRound(env, scheduledTime);
    await synchronizeLushaIdentityDiscovery(env, scheduledTime);
    await synchronizeHunterVerificationQueue(env, scheduledTime);
    await synchronizeEnrichmentBenchmark(env, scheduledTime);
    await rescheduleHourlyOnce(env, scheduledTime);
    await sendCanaryIfRequested(env, scheduledTime);
    await pruneOldObservations(env, scheduledTime);

    const maxCompanies = positiveInteger(env.MAX_COMPANIES_PER_INVOCATION);
    alertsDelivered = await deliverAlertOutbox(env, scheduledTime);
    let paginatedProviderClaimed = false;

    for (let index = 0; index < maxCompanies; index += 1) {
      const company = await claimDueCompany(
        env,
        scheduledTime,
        paginatedProviderClaimed,
      );
      if (!company) break;

      companiesChecked += 1;
      if (PAGINATED_PROVIDERS.has(company.provider)) {
        paginatedProviderClaimed = true;
      }

      try {
        const result = await processCompany(
          env,
          company,
          targetLocations,
          scheduledTime,
        );
        jobsObserved += result.jobsObserved;
        titleMatchesCount += result.titleMatches;
        locationMatchesCount += result.locationMatches;
        alertsQueued += result.alertsQueued;
      } catch (error) {
        companyFailures += 1;
        await recordFailure(env, company.name, scheduledTime, error);
      }
    }
    alertsDelivered += await deliverAlertOutbox(env, scheduledTime);

    watchlistResult = await checkDueWatchlistPage(env, scheduledTime);
    let outreachProcessed = false;
    try {
      outreachProcessed = await processDueOutreach(
        env,
        (text) => sendTelegram(env, text),
        scheduledTime,
      );
    } catch (error) {
      log("error", "outreach_processing_failed", {
        error: errorMessage(error),
      });
    }
    try {
      await processDueFollowUps(
        env,
        (text) => sendTelegram(env, text),
        scheduledTime,
      );
      await reconcileFollowUpSendUnknown(env, scheduledTime);
    } catch (error) {
      log("error", "outreach_follow_up_processing_failed", {
        error: errorMessage(error),
      });
    }
    let contactVerificationsProcessed = 0;
    try {
      contactVerificationsProcessed = await processBulkContactVerifications(
        env,
        scheduledTime,
      );
    } catch (error) {
      log("error", "bulk_contact_verification_processing_failed", {
        error: errorMessage(error),
      });
    }
    let lushaVerificationsProcessed = 0;
    try {
      lushaVerificationsProcessed = await processLushaFirstRound(
        env,
        scheduledTime,
      );
    } catch (error) {
      log("error", "lusha_first_round_processing_failed", {
        error: errorMessage(error),
      });
    }
    let hunterVerificationsProcessed = 0;
    try {
      hunterVerificationsProcessed = await processHunterVerifications(
        env,
        scheduledTime,
      );
    } catch (error) {
      log("error", "hunter_verification_processing_failed", {
        error: errorMessage(error),
      });
    }
    let lushaIdentitiesProcessed = 0;
    try {
      lushaIdentitiesProcessed = await processLushaIdentityDiscovery(
        env,
        scheduledTime,
      );
    } catch (error) {
      log("error", "lusha_identity_discovery_processing_failed", {
        error: errorMessage(error),
      });
    }
    let enrichmentBenchmarkProcessed = 0;
    try {
      enrichmentBenchmarkProcessed = await processEnrichmentBenchmark(
        env,
        scheduledTime,
      );
    } catch (error) {
      log("error", "enrichment_benchmark_processing_failed", {
        error: errorMessage(error),
      });
    }
    let contactEnrichmentProcessed = 0;
    try {
      contactEnrichmentProcessed = await processContactEnrichmentJobs(
        env,
        scheduledTime,
      );
    } catch (error) {
      log("error", "contact_enrichment_processing_failed", {
        error: errorMessage(error),
      });
    }

    const details = {
      companiesChecked,
      jobsObserved,
      titleMatches: titleMatchesCount,
      locationMatches: locationMatchesCount,
      companyFailures,
      alertsQueued,
      alertsDelivered,
      watchlistChecked: watchlistResult.checked,
      watchlistFailed: watchlistResult.failed,
      outreachProcessed,
      contactVerificationsProcessed,
      lushaVerificationsProcessed,
      hunterVerificationsProcessed,
      lushaIdentitiesProcessed,
      enrichmentBenchmarkProcessed,
      contactEnrichmentProcessed,
    };
    log("info", companiesChecked === 0 ? "no_company_due" : "scheduled_batch_completed", details);
    await finishRun(
      companyFailures > 0 || watchlistResult.failed
        ? "partial_failure"
        : "succeeded",
    );
  } catch (error) {
    await finishRun("failed", error);
    throw error;
  }
}

async function health(env: RuntimeEnv): Promise<Response> {
  const [
    total,
    watchlistTotal,
    due,
    failing,
    watchlistFailing,
    observationCount,
    pendingAlerts,
    deadLetterAlerts,
    coverageIncidents,
    outreach,
    contactVerification,
    lushaVerification,
    lushaIdentityDiscovery,
    hunterVerification,
    enrichmentBenchmark,
  ] = await Promise.all([
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM companies WHERE enabled = 1",
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM watchlist_pages
       WHERE enabled = 1 AND archived_at IS NULL`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM companies
       WHERE enabled = 1 AND next_check_at <= ?`,
    )
      .bind(Date.now())
      .first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM companies
       WHERE enabled = 1 AND consecutive_failures > 0`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM watchlist_pages
       WHERE enabled = 1 AND consecutive_failures > 0`,
    ).first<number>("count"),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM job_observations",
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM alert_outbox
       WHERE status IN ('pending', 'processing')`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM alert_outbox
       WHERE status = 'dead_letter'`,
    ).first<number>("count"),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM coverage_incidents
       WHERE status = 'open'`,
    ).first<number>("count"),
    outreachHealth(env),
    contactVerificationHealth(env),
    lushaVerificationHealth(env),
    lushaIdentityDiscoveryHealth(env),
    hunterVerificationHealth(env),
    enrichmentBenchmarkHealth(env),
  ]);

  return Response.json({
    status: "ok",
    catalogVersion: CATALOG_VERSION,
    activeCompanies: total ?? 0,
    dueCompanies: due ?? 0,
    failingCompanies: failing ?? 0,
    watchlistCompanies: watchlistTotal ?? 0,
    failingWatchlistPages: watchlistFailing ?? 0,
    jobObservations: observationCount ?? 0,
    pendingAlerts: pendingAlerts ?? 0,
    deadLetterAlerts: deadLetterAlerts ?? 0,
    openCoverageIncidents: coverageIncidents ?? 0,
    permanentlyPendingCompanies: PENDING_COMPANIES.length,
    outreach,
    contactVerification,
    lushaVerification,
    lushaIdentityDiscovery,
    hunterVerification,
    enrichmentBenchmark,
  });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const outreachResponse = await handleOutreachRequest(
      request,
      env,
      (text) => sendTelegram(env, text),
    );
    if (outreachResponse) {
      return outreachResponse;
    }
    const dashboardResponse = await handleDashboardRequest(request, env);
    if (dashboardResponse) {
      return dashboardResponse;
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return health(env);
    }
    return new Response("Not found", { status: 404 });
  },

  async scheduled(controller, env): Promise<void> {
    await runScheduled(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<RuntimeEnv>;
