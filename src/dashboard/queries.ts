// Read-side D1 queries for the dashboard. Every query is parameterized; every
// caller-supplied filter/sort value is validated against an allowlist before it
// reaches SQL. No query mutates state.

import {
  CATALOG_VERSION,
  WATCHLIST_VERSION,
  PENDING_COMPANIES,
} from "../companies";
import type { DashboardEnv, CoverageStatus } from "./types";
import { isVerifiedStatus } from "./types";
import {
  getTargetLocations,
  type TargetLocation,
} from "../location-preferences";
import {
  enrichmentProviderAvailability,
  type ContactEnrichmentProvider,
} from "../contact-enrichment";
import {
  companyDiscoveryConfigured,
  companyDiscoveryDailyLimit,
  companyDiscoveryResultLimit,
  getCompanyDiscoveryCandidates,
  type CompanyDiscoveryCandidate,
} from "../company-discovery";

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60_000;
const DEFAULT_CHECK_INTERVAL_MINUTES = 60;
const DEFAULT_MAX_COMPANIES_PER_INVOCATION = 4;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export function clampLimit(raw: string | null): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

export function clampOffset(raw: string | null): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

function first<T>(row: Record<string, unknown> | null, key: string): T | null {
  if (!row) return null;
  return (row[key] as T) ?? null;
}

function positiveInteger(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export interface OverviewData {
  catalogVersion: string;
  watchlistVersion: string;
  generatedAt: number;
  lastSuccessfulRunAt: number | null;
  latestRun: {
    startedAt: number;
    completedAt: number | null;
    status: string;
    companiesChecked: number;
    watchlistPagesChecked: number;
    jobsObserved: number;
    titleMatches: number;
    locationMatches: number;
    alertsQueued: number;
    alertsDelivered: number;
    failures: number;
    durationMs: number | null;
  } | null;
  coverageCycle: {
    targetWindowMinutes: number;
    checkedInWindow: number;
    activeFeeds: number;
    dueNow: number;
    behindSchedule: number;
    maxPerInvocation: number;
    hourlyCapacity: number;
    estimatedCycleMinutes: number;
    nextDue: {
      name: string;
      at: number;
    } | null;
  };
  activeFeeds: number;
  watchlistEmployers: number;
  permanentlyPending: number;
  dueEmployers: number;
  failingFeeds: number;
  failingWatchlistPages: number;
  openCoverageIncidents: number;
  pendingAlerts: number;
  deadLetterAlerts: number;
  observationsRecent: number;
  relevantJobsRecent: number;
  contacts: {
    verified: number;
    unverified: number;
    missingEmail: number;
    missingLeader: number;
  };
}

export async function getOverview(env: DashboardEnv): Promise<OverviewData> {
  const now = Date.now();
  const recentSince = now - RECENT_WINDOW_MS;
  const targetWindowMinutes = positiveInteger(
    env.CHECK_INTERVAL_MINUTES,
    DEFAULT_CHECK_INTERVAL_MINUTES,
  );
  const maxPerInvocation = positiveInteger(
    env.MAX_COMPANIES_PER_INVOCATION,
    DEFAULT_MAX_COMPANIES_PER_INVOCATION,
  );
  const targetWindowSince = now - targetWindowMinutes * 60_000;
  const behindScheduleCutoff = now - 5 * 60_000;
  const db = env.DB;
  const [
    lastSuccess,
    active,
    watchActive,
    due,
    failing,
    watchFailing,
    coverage,
    pending,
    dead,
    obsRecent,
    relevantRecent,
    contactRow,
    latestRun,
    checkedInWindow,
    behindSchedule,
    nextDue,
  ] = await Promise.all([
    db.prepare("SELECT MAX(last_success_at) AS v FROM companies WHERE enabled = 1").first(),
    db.prepare("SELECT COUNT(*) AS v FROM companies WHERE enabled = 1").first(),
    db.prepare("SELECT COUNT(*) AS v FROM watchlist_pages WHERE enabled = 1").first(),
    db
      .prepare("SELECT COUNT(*) AS v FROM companies WHERE enabled = 1 AND next_check_at <= ?")
      .bind(now)
      .first(),
    db.prepare("SELECT COUNT(*) AS v FROM companies WHERE enabled = 1 AND consecutive_failures > 0").first(),
    db.prepare("SELECT COUNT(*) AS v FROM watchlist_pages WHERE enabled = 1 AND consecutive_failures > 0").first(),
    db.prepare("SELECT COUNT(*) AS v FROM coverage_incidents WHERE status = 'open'").first(),
    db.prepare("SELECT COUNT(*) AS v FROM alert_outbox WHERE status IN ('pending','processing')").first(),
    db.prepare("SELECT COUNT(*) AS v FROM alert_outbox WHERE status = 'dead_letter'").first(),
    db
      .prepare("SELECT COUNT(*) AS v FROM job_observations WHERE last_observed_at >= ?")
      .bind(recentSince)
      .first(),
    db
      .prepare(
        "SELECT COUNT(*) AS v FROM job_observations WHERE last_observed_at >= ? AND decision IN ('alert_queued','alerted')",
      )
      .bind(recentSince)
      .first(),
    db
      .prepare(
        `SELECT
           SUM(CASE WHEN contact_email_status IN ('valid','user_verified') THEN 1 ELSE 0 END) AS verified,
           SUM(CASE WHEN contact_email IS NOT NULL AND contact_email_status = 'unverified' THEN 1 ELSE 0 END) AS unverified,
           SUM(CASE WHEN contact_name IS NOT NULL AND contact_email IS NULL THEN 1 ELSE 0 END) AS missing_email,
           SUM(CASE WHEN contact_name IS NULL THEN 1 ELSE 0 END) AS missing_leader
         FROM (
           SELECT contact_name, contact_email, contact_email_status
           FROM companies WHERE enabled = 1 AND archived_at IS NULL
           UNION ALL
           SELECT contact_name, contact_email, contact_email_status
           FROM watchlist_pages WHERE enabled = 1 AND archived_at IS NULL
         )`,
      )
      .first(),
    db
      .prepare(
        `SELECT started_at, completed_at, status, companies_checked,
                watchlist_pages_checked, jobs_observed, title_matches,
                location_matches, alerts_queued, alerts_delivered,
                company_failures, duration_ms
         FROM scheduled_runs
         ORDER BY started_at DESC
         LIMIT 1`,
      )
      .first(),
    db
      .prepare(
        `SELECT COUNT(*) AS v
         FROM companies
         WHERE enabled = 1
           AND archived_at IS NULL
           AND last_checked_at >= ?`,
      )
      .bind(targetWindowSince)
      .first(),
    db
      .prepare(
        `SELECT COUNT(*) AS v
         FROM companies
         WHERE enabled = 1
           AND archived_at IS NULL
           AND next_check_at <= ?`,
      )
      .bind(behindScheduleCutoff)
      .first(),
    db
      .prepare(
        `SELECT COALESCE(display_name, name) AS name, next_check_at
         FROM companies
         WHERE enabled = 1
           AND archived_at IS NULL
         ORDER BY next_check_at ASC
         LIMIT 1`,
      )
      .first(),
  ]);

  const activeFeeds = first<number>(active, "v") ?? 0;
  const hourlyCapacity = maxPerInvocation * 60;

  return {
    catalogVersion: CATALOG_VERSION,
    watchlistVersion: WATCHLIST_VERSION,
    generatedAt: now,
    lastSuccessfulRunAt: first<number>(lastSuccess, "v"),
    latestRun: latestRun
      ? {
          startedAt: Number(latestRun.started_at),
          completedAt:
            latestRun.completed_at === null
              ? null
              : Number(latestRun.completed_at),
          status: String(latestRun.status),
          companiesChecked: Number(latestRun.companies_checked) || 0,
          watchlistPagesChecked:
            Number(latestRun.watchlist_pages_checked) || 0,
          jobsObserved: Number(latestRun.jobs_observed) || 0,
          titleMatches: Number(latestRun.title_matches) || 0,
          locationMatches: Number(latestRun.location_matches) || 0,
          alertsQueued: Number(latestRun.alerts_queued) || 0,
          alertsDelivered: Number(latestRun.alerts_delivered) || 0,
          failures: Number(latestRun.company_failures) || 0,
          durationMs:
            latestRun.duration_ms === null
              ? null
              : Number(latestRun.duration_ms),
        }
      : null,
    coverageCycle: {
      targetWindowMinutes,
      checkedInWindow: first<number>(checkedInWindow, "v") ?? 0,
      activeFeeds,
      dueNow: first<number>(due, "v") ?? 0,
      behindSchedule: first<number>(behindSchedule, "v") ?? 0,
      maxPerInvocation,
      hourlyCapacity,
      estimatedCycleMinutes:
        activeFeeds === 0 ? 0 : Math.ceil(activeFeeds / maxPerInvocation),
      nextDue: nextDue
        ? {
            name: String(nextDue.name),
            at: Number(nextDue.next_check_at),
          }
        : null,
    },
    activeFeeds,
    watchlistEmployers: first<number>(watchActive, "v") ?? 0,
    permanentlyPending: PENDING_COMPANIES.length,
    dueEmployers: first<number>(due, "v") ?? 0,
    failingFeeds: first<number>(failing, "v") ?? 0,
    failingWatchlistPages: first<number>(watchFailing, "v") ?? 0,
    openCoverageIncidents: first<number>(coverage, "v") ?? 0,
    pendingAlerts: first<number>(pending, "v") ?? 0,
    deadLetterAlerts: first<number>(dead, "v") ?? 0,
    observationsRecent: first<number>(obsRecent, "v") ?? 0,
    relevantJobsRecent: first<number>(relevantRecent, "v") ?? 0,
    contacts: {
      verified: first<number>(contactRow, "verified") ?? 0,
      unverified: first<number>(contactRow, "unverified") ?? 0,
      missingEmail: first<number>(contactRow, "missing_email") ?? 0,
      missingLeader: first<number>(contactRow, "missing_leader") ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------

export interface CompanyListRow {
  key: string;
  name: string;
  displayName: string;
  kind: "feed" | "watchlist";
  provider: string | null;
  identifier: string | null;
  url: string | null;
  enabled: boolean;
  lastSuccessAt: number | null;
  nextCheckAt: number | null;
  consecutiveFailures: number;
  coverageStatus: CoverageStatus;
  jobsObserved: number;
  relevantJobs: number;
  contactName: string | null;
  contactTitle: string | null;
  contactEmail: string | null;
  contactEmailStatus: string | null;
  contactLinkedInUrl: string | null;
  companyDomain: string | null;
  contactSource: "d1";
  isExecutiveFallback: boolean;
  archivedAt: number | null;
  revision: number;
  careersUrl: string | null;
}

function coverageStatus(consecutiveFailures: number, openIncident: boolean): CoverageStatus {
  if (openIncident) return "warning";
  if (consecutiveFailures > 0) return "failing";
  return "healthy";
}

function isExecFallback(title: string | null): boolean {
  return (title ?? "").toLowerCase().includes("executive fallback");
}

export async function getCompanies(env: DashboardEnv): Promise<CompanyListRow[]> {
  const db = env.DB;
  const [feeds, watch, obsCounts, openIncidents] = await Promise.all([
    db
      .prepare(
        `SELECT name, display_name, provider, identifier, careers_url, enabled,
                last_success_at, next_check_at, consecutive_failures,
                contact_name, contact_title, contact_email, contact_email_status,
                contact_linkedin_url, company_domain,
                archived_at, revision
         FROM companies`,
      )
      .all(),
    db
      .prepare(
        `SELECT name, display_name, url, enabled, next_check_at, last_checked_at,
                consecutive_failures, contact_name, contact_title, contact_email,
                contact_email_status, contact_linkedin_url, company_domain,
                archived_at, revision
         FROM watchlist_pages`,
      )
      .all(),
    db
      .prepare(
        `SELECT company,
                COUNT(*) AS observed,
                SUM(CASE WHEN decision IN ('alert_queued','alerted') THEN 1 ELSE 0 END) AS relevant
         FROM job_observations GROUP BY company`,
      )
      .all(),
    db
      .prepare("SELECT source_type, source_name FROM coverage_incidents WHERE status = 'open'")
      .all(),
  ]);

  const obs = new Map<string, { observed: number; relevant: number }>();
  for (const r of obsCounts.results as Record<string, unknown>[]) {
    obs.set(String(r.company), {
      observed: Number(r.observed) || 0,
      relevant: Number(r.relevant) || 0,
    });
  }
  const openFeed = new Set<string>();
  const openWatch = new Set<string>();
  for (const r of openIncidents.results as Record<string, unknown>[]) {
    (r.source_type === "watchlist" ? openWatch : openFeed).add(String(r.source_name));
  }

  const rows: CompanyListRow[] = [];
  for (const r of feeds.results as Record<string, unknown>[]) {
    const key = String(r.name);
    const displayName = String(r.display_name ?? r.name);
    const counts = obs.get(key) ?? { observed: 0, relevant: 0 };
    const failures = Number(r.consecutive_failures) || 0;
    rows.push({
      key,
      name: displayName,
      displayName,
      kind: "feed",
      provider: (r.provider as string) ?? null,
      identifier: (r.identifier as string) ?? null,
      url: null,
      careersUrl: (r.careers_url as string) ?? null,
      enabled: Number(r.enabled) === 1,
      lastSuccessAt: (r.last_success_at as number) ?? null,
      nextCheckAt: (r.next_check_at as number) ?? null,
      consecutiveFailures: failures,
      coverageStatus: coverageStatus(failures, openFeed.has(key)),
      jobsObserved: counts.observed,
      relevantJobs: counts.relevant,
      contactName: (r.contact_name as string) ?? null,
      contactTitle: (r.contact_title as string) ?? null,
      contactEmail: (r.contact_email as string) ?? null,
      contactEmailStatus: (r.contact_email_status as string) ?? null,
      contactLinkedInUrl: (r.contact_linkedin_url as string) ?? null,
      companyDomain: (r.company_domain as string) ?? null,
      contactSource: "d1",
      isExecutiveFallback: isExecFallback((r.contact_title as string) ?? null),
      archivedAt: (r.archived_at as number) ?? null,
      revision: Number(r.revision) || 1,
    });
  }

  for (const r of watch.results as Record<string, unknown>[]) {
    const key = String(r.name);
    const displayName = String(r.display_name ?? r.name);
    const counts = obs.get(key) ?? { observed: 0, relevant: 0 };
    const failures = Number(r.consecutive_failures) || 0;
    rows.push({
      key,
      name: displayName,
      displayName,
      kind: "watchlist",
      provider: null,
      identifier: null,
      url: (r.url as string) ?? null,
      careersUrl: null,
      enabled: Number(r.enabled) === 1,
      lastSuccessAt: (r.last_checked_at as number) ?? null,
      nextCheckAt: (r.next_check_at as number) ?? null,
      consecutiveFailures: failures,
      coverageStatus: coverageStatus(failures, openWatch.has(key)),
      jobsObserved: counts.observed,
      relevantJobs: counts.relevant,
      contactName: (r.contact_name as string) ?? null,
      contactTitle: (r.contact_title as string) ?? null,
      contactEmail: (r.contact_email as string) ?? null,
      contactEmailStatus: (r.contact_email_status as string) ?? null,
      contactLinkedInUrl: (r.contact_linkedin_url as string) ?? null,
      companyDomain: (r.company_domain as string) ?? null,
      contactSource: "d1",
      isExecutiveFallback: isExecFallback((r.contact_title as string) ?? null),
      archivedAt: (r.archived_at as number) ?? null,
      revision: Number(r.revision) || 1,
    });
  }

  rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return rows;
}

// ---------------------------------------------------------------------------
// Company detail
// ---------------------------------------------------------------------------

export interface CompanyDetail {
  base: CompanyListRow | null;
  recentJobs: JobRow[];
  coverageIncidents: Record<string, unknown>[];
  outreachCases: Record<string, unknown>[];
  verificationEvidence: Record<string, unknown>[];
  secondaryContacts: Record<string, unknown>[];
  auditLog: Record<string, unknown>[];
  enrichmentJobs: Record<string, unknown>[];
  enrichmentProviders: Record<ContactEnrichmentProvider, boolean>;
}

export async function getCompanyDetail(
  env: DashboardEnv,
  name: string,
): Promise<CompanyDetail> {
  const db = env.DB;
  const all = await getCompanies(env);
  const base = all.find((c) => c.key === name) ?? null;

  const [
    jobs,
    incidents,
    outreach,
    contactVer,
    hunterVer,
    secondaryContacts,
    auditLog,
    enrichmentJobs,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT company, job_id, title, location, url, decision, reason,
                first_observed_at, last_observed_at, alerted_at
         FROM job_observations WHERE company = ? ORDER BY last_observed_at DESC LIMIT 100`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT source_type, status, reason, baseline_count, observed_count,
                consecutive_count, first_detected_at, last_detected_at, resolved_at
         FROM coverage_incidents WHERE source_name = ? ORDER BY last_detected_at DESC`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT id, job_title, job_url, job_location, status, contact_name, contact_title,
                contact_email, contact_email_status, sent_at, rejected_at, last_error, updated_at
         FROM outreach_cases WHERE company = ? ORDER BY updated_at DESC LIMIT 50`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT 'wiza' AS provider, status, candidate_classification, verified_email, verified_at
         FROM contact_verifications WHERE company = ?`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT 'hunter' AS provider, status, hunter_score, checked_at
         FROM hunter_email_verifications WHERE company = ?`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT id, contact_name, contact_title, contact_email,
                contact_email_status, contact_linkedin_url, revision,
                updated_at
         FROM secondary_contacts
         WHERE source_name = ? AND archived_at IS NULL
         ORDER BY id`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT actor, action, before_json, after_json, created_at
         FROM catalog_audit_log
         WHERE entity_key = ?
         ORDER BY created_at DESC LIMIT 25`,
      )
      .bind(name)
      .all(),
    db
      .prepare(
        `SELECT id, contact_id, provider, status, input_name, input_title,
                input_email, input_linkedin_url, input_company_domain,
                result_name, result_title, result_email,
                result_email_status, result_linkedin_url, credits_used,
                last_error, created_at, updated_at, completed_at
         FROM contact_enrichment_jobs
         WHERE source_name = ?
         ORDER BY created_at DESC LIMIT 50`,
      )
      .bind(name)
      .all(),
  ]);

  return {
    base,
    recentJobs: (jobs.results as Record<string, unknown>[]).map(toJobRow),
    coverageIncidents: incidents.results as Record<string, unknown>[],
    outreachCases: outreach.results as Record<string, unknown>[],
    verificationEvidence: [
      ...(contactVer.results as Record<string, unknown>[]),
      ...(hunterVer.results as Record<string, unknown>[]),
    ],
    secondaryContacts: secondaryContacts.results as Record<string, unknown>[],
    auditLog: auditLog.results as Record<string, unknown>[],
    enrichmentJobs: enrichmentJobs.results as Record<string, unknown>[],
    enrichmentProviders: enrichmentProviderAvailability(env),
  };
}

// ---------------------------------------------------------------------------
// Employer discovery directory
// ---------------------------------------------------------------------------

export interface EmployerDirectoryRow {
  key: string;
  displayName: string;
  sourceType: "company" | "watchlist";
  provider: string | null;
  sectors: string[];
  monitoring: boolean;
  archived: boolean;
}

export interface EmployerDirectoryData {
  sectors: string[];
  rows: EmployerDirectoryRow[];
  selectedSector: string | null;
  search: string;
  externalConfigured: boolean;
  externalResultLimit: number;
  externalDailyLimit: number;
  candidates: CompanyDiscoveryCandidate[];
}

export interface EmployerAutocompleteRow {
  directoryKey: string;
  displayName: string;
  sectors: string[];
  monitoring: boolean;
}

export async function getEmployerAutocomplete(
  env: DashboardEnv,
  rawSearch: string,
): Promise<EmployerAutocompleteRow[]> {
  const search = rawSearch.trim().slice(0, 80);
  if (search.length < 2) return [];
  const escaped = search.replace(/[\\%_]/g, "\\$&");
  const rows = await env.DB.prepare(
    `SELECT d.directory_key, d.display_name,
            GROUP_CONCAT(s.sector, '||') AS sectors,
            CASE WHEN c.name IS NOT NULL OR w.name IS NOT NULL THEN 1 ELSE 0 END AS monitoring
     FROM employer_directory d
     LEFT JOIN employer_directory_sectors s
       ON s.directory_key = d.directory_key
     LEFT JOIN companies c
       ON d.source_type = 'company'
      AND c.display_name = d.display_name COLLATE NOCASE
      AND c.archived_at IS NULL
     LEFT JOIN watchlist_pages w
       ON d.source_type = 'watchlist'
      AND w.display_name = d.display_name COLLATE NOCASE
      AND w.archived_at IS NULL
     WHERE d.enabled = 1 AND d.display_name LIKE ? ESCAPE '\\'
     GROUP BY d.directory_key
     ORDER BY d.display_name COLLATE NOCASE
     LIMIT 10`,
  )
    .bind(`${escaped}%`)
    .all<Record<string, unknown>>();
  return rows.results.map((row) => ({
    directoryKey: String(row.directory_key),
    displayName: String(row.display_name),
    sectors: String(row.sectors ?? "").split("||").filter(Boolean),
    monitoring: Number(row.monitoring) === 1,
  }));
}

export async function getEmployerDirectory(
  env: DashboardEnv,
  selectedSector: string | null,
  search: string,
): Promise<EmployerDirectoryData> {
  const sectorRows = await env.DB.prepare(
    `SELECT DISTINCT sector FROM employer_directory_sectors
     ORDER BY sector COLLATE NOCASE`,
  ).all<{ sector: string }>();
  const sectors = sectorRows.results.map((row) => row.sector);
  const sector = selectedSector && sectors.includes(selectedSector)
    ? selectedSector
    : null;
  const normalizedSearch = search.trim().slice(0, 120);
  const clauses = ["d.enabled = 1"];
  const binds: unknown[] = [];
  if (sector) {
    clauses.push(
      `EXISTS (
         SELECT 1 FROM employer_directory_sectors selected
         WHERE selected.directory_key = d.directory_key
           AND selected.sector = ? COLLATE NOCASE
       )`,
    );
    binds.push(sector);
  }
  if (normalizedSearch) {
    clauses.push("d.display_name LIKE ? ESCAPE '\\'");
    binds.push(`%${normalizedSearch.replace(/[\\%_]/g, "\\$&")}%`);
  }
  const rows = await env.DB.prepare(
    `SELECT d.directory_key, d.display_name, d.source_type, d.provider,
            GROUP_CONCAT(s.sector, '||') AS sectors,
            CASE WHEN c.name IS NOT NULL OR w.name IS NOT NULL THEN 1 ELSE 0 END AS monitoring,
            CASE
              WHEN c.name IS NOT NULL THEN c.archived_at
              WHEN w.name IS NOT NULL THEN w.archived_at
              ELSE NULL
            END AS archived_at
     FROM employer_directory d
     LEFT JOIN employer_directory_sectors s
       ON s.directory_key = d.directory_key
     LEFT JOIN companies c
       ON d.source_type = 'company'
      AND c.display_name = d.display_name COLLATE NOCASE
     LEFT JOIN watchlist_pages w
       ON d.source_type = 'watchlist'
      AND w.display_name = d.display_name COLLATE NOCASE
     WHERE ${clauses.join(" AND ")}
     GROUP BY d.directory_key
     ORDER BY d.display_name COLLATE NOCASE`,
  )
    .bind(...binds)
    .all<Record<string, unknown>>();
  return {
    sectors,
    selectedSector: sector,
    search: normalizedSearch,
    externalConfigured: companyDiscoveryConfigured(env),
    externalResultLimit: companyDiscoveryResultLimit(env),
    externalDailyLimit: companyDiscoveryDailyLimit(env),
    candidates: await getCompanyDiscoveryCandidates(env),
    rows: rows.results.map((row) => ({
      key: String(row.directory_key),
      displayName: String(row.display_name),
      sourceType: row.source_type === "watchlist" ? "watchlist" : "company",
      provider: (row.provider as string) ?? null,
      sectors: String(row.sectors ?? "").split("||").filter(Boolean),
      monitoring: Number(row.monitoring) === 1 && row.archived_at === null,
      archived: Number(row.monitoring) === 1 && row.archived_at !== null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Jobs (server-paginated)
// ---------------------------------------------------------------------------

export interface JobRow {
  sourceCompany: string;
  company: string;
  jobId: string;
  title: string;
  location: string | null;
  url: string;
  decision: string;
  reason: string | null;
  firstObservedAt: number;
  lastObservedAt: number;
  alertedAt: number | null;
  contactMethod: string | null;
  contactedManuallyAt: number | null;
}

function toJobRow(r: Record<string, unknown>): JobRow {
  return {
    sourceCompany: String(r.source_company),
    company: String(r.company),
    jobId: String(r.job_id),
    title: String(r.title),
    location: (r.location as string) ?? null,
    url: String(r.url),
    decision: String(r.decision),
    reason: (r.reason as string) ?? null,
    firstObservedAt: Number(r.first_observed_at),
    lastObservedAt: Number(r.last_observed_at),
    alertedAt: (r.alerted_at as number) ?? null,
    contactMethod: (r.contact_method as string) ?? null,
    contactedManuallyAt: (r.contacted_manually_at as number) ?? null,
  };
}

const JOB_DECISIONS = new Set([
  "title_excluded",
  "location_excluded",
  "baseline_suppressed",
  "alert_queued",
  "alerted",
]);

export interface JobsQuery {
  decision: string | null;
  company: string | null;
  from: number | null;
  to: number | null;
  limit: number;
  offset: number;
}

export function parseJobsQuery(params: URLSearchParams): JobsQuery {
  const decisionRaw = params.get("decision");
  const decision = decisionRaw && JOB_DECISIONS.has(decisionRaw) ? decisionRaw : null;
  const fromRaw = Number.parseInt(params.get("from") ?? "", 10);
  const toRaw = Number.parseInt(params.get("to") ?? "", 10);
  return {
    decision,
    company: params.get("company"),
    from: Number.isFinite(fromRaw) ? fromRaw : null,
    to: Number.isFinite(toRaw) ? toRaw : null,
    limit: clampLimit(params.get("limit")),
    offset: clampOffset(params.get("offset")),
  };
}

export async function getJobs(
  env: DashboardEnv,
  q: JobsQuery,
): Promise<{ rows: JobRow[]; total: number }> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (q.decision) {
    where.push("o.decision = ?");
    binds.push(q.decision);
  }
  if (q.company) {
    where.push("o.company = ?");
    binds.push(q.company);
  }
  if (q.from !== null) {
    where.push("o.last_observed_at >= ?");
    binds.push(q.from);
  }
  if (q.to !== null) {
    where.push("o.last_observed_at <= ?");
    binds.push(q.to);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [rows, count] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(c.display_name, o.company) AS company,
              o.company AS source_company,
              o.job_id, o.title, o.location, o.url, o.decision, o.reason,
              o.first_observed_at, o.last_observed_at, o.alerted_at,
              oc.contact_method, oc.contacted_manually_at
       FROM job_observations AS o
       LEFT JOIN companies AS c ON c.name = o.company
       LEFT JOIN outreach_cases AS oc
         ON oc.company = o.company AND oc.job_id = o.job_id
       ${clause}
       ORDER BY o.last_observed_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(...binds, q.limit, q.offset)
      .all(),
    env.DB.prepare(
      `SELECT COUNT(*) AS v
       FROM job_observations AS o
       LEFT JOIN outreach_cases AS oc
         ON oc.company = o.company AND oc.job_id = o.job_id
       ${clause}`,
    )
      .bind(...binds)
      .first(),
  ]);
  return {
    rows: (rows.results as Record<string, unknown>[]).map(toJobRow),
    total: first<number>(count, "v") ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export interface ContactRow {
  key: string;
  company: string;
  kind: "feed" | "watchlist";
  contactName: string | null;
  contactTitle: string | null;
  contactEmail: string | null;
  contactEmailStatus: string | null;
  isExecutiveFallback: boolean;
  outreachEligible: boolean;
  contactSource: "d1";
}

export async function getContacts(
  env: DashboardEnv,
): Promise<ContactRow[]> {
  const companies = await getCompanies(env);
  const outreachEnabled = env.OUTREACH_ENABLED === "true";
  return companies.map((c) => ({
    key: c.key,
    company: c.displayName,
    kind: c.kind,
    contactName: c.contactName,
    contactTitle: c.contactTitle,
    contactEmail: c.contactEmail,
    contactEmailStatus: c.contactEmailStatus,
    isExecutiveFallback: c.isExecutiveFallback,
    outreachEligible: outreachEnabled && isVerifiedStatus(c.contactEmailStatus),
    contactSource: c.contactSource,
  }));
}

// ---------------------------------------------------------------------------
// Incidents / reliability
// ---------------------------------------------------------------------------

export interface IncidentsData {
  coverageIncidents: Record<string, unknown>[];
  deadLetters: Record<string, unknown>[];
  feedFailuresByProvider: { provider: string; count: number; companies: string[] }[];
  watchlistFailures: { name: string; consecutiveFailures: number; lastError: string | null }[];
}

export async function getIncidents(env: DashboardEnv): Promise<IncidentsData> {
  const db = env.DB;
  const [incidents, dead, failing, watchFailing] = await Promise.all([
    db
      .prepare(
        `SELECT source_type, source_name, status, reason, baseline_count, observed_count,
                consecutive_count, first_detected_at, last_detected_at, resolved_at
         FROM coverage_incidents ORDER BY status ASC, last_detected_at DESC LIMIT 200`,
      )
      .all(),
    db
      .prepare(
        `SELECT company, job_id, title, url, attempts, last_error, updated_at
         FROM alert_outbox WHERE status = 'dead_letter' ORDER BY updated_at DESC LIMIT 200`,
      )
      .all(),
    db
      .prepare(
        `SELECT name, provider, consecutive_failures, last_error
         FROM companies WHERE enabled = 1 AND consecutive_failures > 0
         ORDER BY provider, name`,
      )
      .all(),
    db
      .prepare(
        `SELECT name, consecutive_failures, last_error
         FROM watchlist_pages WHERE enabled = 1 AND consecutive_failures > 0
         ORDER BY name`,
      )
      .all(),
  ]);

  const byProvider = new Map<string, { count: number; companies: string[] }>();
  for (const r of failing.results as Record<string, unknown>[]) {
    const provider = String(r.provider);
    const entry = byProvider.get(provider) ?? { count: 0, companies: [] };
    entry.count += 1;
    entry.companies.push(String(r.name));
    byProvider.set(provider, entry);
  }

  return {
    coverageIncidents: incidents.results as Record<string, unknown>[],
    deadLetters: dead.results as Record<string, unknown>[],
    feedFailuresByProvider: [...byProvider.entries()].map(([provider, v]) => ({
      provider,
      count: v.count,
      companies: v.companies,
    })),
    watchlistFailures: (watchFailing.results as Record<string, unknown>[]).map((r) => ({
      name: String(r.name),
      consecutiveFailures: Number(r.consecutive_failures) || 0,
      lastError: (r.last_error as string) ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Outreach (read-only mirror)
// ---------------------------------------------------------------------------

const OUTREACH_STATUSES = new Set([
  "research_queued",
  "reveal_pending",
  "list_pending",
  "draft_ready",
  "awaiting_approval",
  "sending",
  "sent",
  "rejected",
  "failed",
  "send_failed",
]);

export async function getOutreach(
  env: DashboardEnv,
  statusFilter: string | null,
  limit: number,
  offset: number,
): Promise<{ rows: Record<string, unknown>[]; total: number; enabled: boolean }> {
  const status = statusFilter && OUTREACH_STATUSES.has(statusFilter) ? statusFilter : null;
  const clause = status ? "WHERE status = ?" : "";
  const binds = status ? [status] : [];
  const [rows, count] = await Promise.all([
    env.DB.prepare(
      `SELECT id, company, job_title, job_url, job_location, status,
              contact_name, contact_title, contact_email_status,
              sent_at, rejected_at, last_error, updated_at,
              contact_method, contacted_manually_at, follow_up_at,
              follow_up_status, follow_up_draft_revision
       FROM outreach_cases ${clause} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(...binds, limit, offset)
      .all(),
    env.DB.prepare(`SELECT COUNT(*) AS v FROM outreach_cases ${clause}`)
      .bind(...binds)
      .first(),
  ]);
  return {
    rows: rows.results as Record<string, unknown>[],
    total: first<number>(count, "v") ?? 0,
    enabled: env.OUTREACH_ENABLED === "true",
  };
}

// ---------------------------------------------------------------------------
// Settings (non-secret; secrets shown as presence only)
// ---------------------------------------------------------------------------

export interface SettingsData {
  catalogVersion: string;
  watchlistVersion: string;
  vars: Record<string, string | null>;
  outreachEnabled: boolean;
  secrets: { name: string; configured: boolean }[];
  featureFlags: { key: string; value: string }[];
  targetLocations: TargetLocation[];
}

export async function getSettings(env: DashboardEnv): Promise<SettingsData> {
  const [flags, targetLocations] = await Promise.all([
    env.DB.prepare(
      `SELECT key, value FROM settings WHERE key LIKE '%enabled%' ORDER BY key`,
    ).all(),
    getTargetLocations(env),
  ]);

  const secretPresent = (v: string | undefined): boolean =>
    typeof v === "string" && v.length > 0;

  return {
    catalogVersion: CATALOG_VERSION,
    watchlistVersion: WATCHLIST_VERSION,
    vars: {
      CHECK_INTERVAL_MINUTES: env.CHECK_INTERVAL_MINUTES ?? null,
      MAX_COMPANIES_PER_INVOCATION: env.MAX_COMPANIES_PER_INVOCATION ?? null,
      FAILURE_RETRY_MINUTES: env.FAILURE_RETRY_MINUTES ?? null,
      PUBLIC_BASE_URL: env.PUBLIC_BASE_URL ?? null,
      GMAIL_SENDER_EMAIL: env.GMAIL_SENDER_EMAIL ?? null,
      CONTACT_ENRICHMENT_MAX_PER_INVOCATION:
        env.CONTACT_ENRICHMENT_MAX_PER_INVOCATION ?? null,
      CONTACT_ENRICHMENT_DAILY_LIMIT:
        env.CONTACT_ENRICHMENT_DAILY_LIMIT ?? null,
      COMPANY_DISCOVERY_RESULT_LIMIT:
        env.COMPANY_DISCOVERY_RESULT_LIMIT ?? null,
      COMPANY_DISCOVERY_DAILY_LIMIT:
        env.COMPANY_DISCOVERY_DAILY_LIMIT ?? null,
      STARTER_CATALOG_MODE: env.STARTER_CATALOG_MODE ?? null,
    },
    outreachEnabled: env.OUTREACH_ENABLED === "true",
    secrets: [
      { name: "TELEGRAM_BOT_TOKEN", configured: secretPresent(env.TELEGRAM_BOT_TOKEN) },
      { name: "TELEGRAM_CHAT_ID", configured: secretPresent(env.TELEGRAM_CHAT_ID) },
      { name: "WIZA_API_KEY", configured: secretPresent(env.WIZA_API_KEY) },
      { name: "LUSHA_API_KEY", configured: secretPresent(env.LUSHA_API_KEY) },
      { name: "HUNTER_API_KEY", configured: secretPresent(env.HUNTER_API_KEY) },
      { name: "BETTERCONTACT_API_KEY", configured: secretPresent(env.BETTERCONTACT_API_KEY) },
      { name: "FULLENRICH_API_KEY", configured: secretPresent(env.FULLENRICH_API_KEY) },
      { name: "PDL_API_KEY", configured: secretPresent(env.PDL_API_KEY) },
      { name: "GOOGLE_GMAIL_CLIENT_ID", configured: secretPresent(env.GOOGLE_GMAIL_CLIENT_ID) },
      { name: "GOOGLE_GMAIL_CLIENT_SECRET", configured: secretPresent(env.GOOGLE_GMAIL_CLIENT_SECRET) },
      { name: "GOOGLE_GMAIL_REFRESH_TOKEN", configured: secretPresent(env.GOOGLE_GMAIL_REFRESH_TOKEN) },
    ],
    featureFlags: (flags.results as Record<string, unknown>[]).map((r) => ({
      key: String(r.key),
      value: String(r.value),
    })),
    targetLocations,
  };
}
