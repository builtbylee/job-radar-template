import {
  PROVIDERS,
  type ContactEmailStatus,
  type CompanyDefinition,
  type Provider,
} from "../companies";
import { fetchJobs, type Job } from "../fetchers";
import { locationMatches, titleMatches } from "../matching";
import {
  getTargetLocations,
  validateTargetLocations,
  type TargetLocation,
} from "../location-preferences";
import type { DashboardEnv } from "./types";

export type CatalogKind = "feed" | "watchlist";

export class CatalogMutationError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const MANUAL_CONTACT_METHODS = new Set([
  "email",
  "linkedin",
  "phone",
  "other",
]);

export async function markJobContactedManually(
  request: Request,
  env: DashboardEnv,
  actor: string,
): Promise<{ ok: true; followUpAt: number }> {
  const raw = objectBody(await request.json().catch(() => null));
  const company = mutationValue(raw.company, "Company", 240, true);
  const jobId = mutationValue(raw.jobId, "Job ID", 500, true);
  const method = mutationValue(raw.method, "Contact method", 20, true);
  const note = mutationValue(raw.note, "Note", 2_000);
  const contactedAt = Number(raw.contactedAt);
  if (!company || !jobId || !method || !MANUAL_CONTACT_METHODS.has(method)) {
    throw new CatalogMutationError("Manual contact details are invalid", 400);
  }
  if (
    !Number.isFinite(contactedAt) ||
    contactedAt < Date.now() - 365 * 24 * 60 * 60_000 ||
    contactedAt > Date.now() + 5 * 60_000
  ) {
    throw new CatalogMutationError("Contact date is invalid", 400);
  }
  const job = await env.DB.prepare(
    `SELECT o.company, o.job_id, o.title, o.url, o.location,
            c.contact_name, c.contact_title, c.contact_email,
            c.contact_email_status, c.contact_linkedin_url
     FROM job_observations AS o
     LEFT JOIN companies AS c ON c.name = o.company
     WHERE o.company = ? AND o.job_id = ?`,
  )
    .bind(company, jobId)
    .first<Record<string, unknown>>();
  if (!job) throw new CatalogMutationError("Job observation not found", 404);

  const existing = await env.DB.prepare(
    `SELECT id, status, contact_method, sent_at
     FROM outreach_cases WHERE company = ? AND job_id = ?`,
  )
    .bind(company, jobId)
    .first<{
      id: number;
      status: string;
      contact_method: string | null;
      sent_at: number | null;
    }>();
  if (
    existing?.sent_at &&
    existing.contact_method === "gmail"
  ) {
    throw new CatalogMutationError(
      "This outreach was already sent through Job Radar.",
      409,
    );
  }

  const now = Date.now();
  const followUpAt = contactedAt + 5 * 24 * 60 * 60_000;
  if (existing) {
    await env.DB.prepare(
      `UPDATE outreach_cases
       SET status = 'sent', contact_method = ?, contacted_manually_at = ?,
           manual_contact_note = ?, sent_at = ?, follow_up_at = ?,
           follow_up_done_at = NULL, follow_up_status = NULL,
           follow_up_approval_token_hash = NULL, outcome = 'awaiting_reply',
           approval_token_hash = NULL, updated_at = ?, last_error = NULL
       WHERE id = ?`,
    )
      .bind(method, contactedAt, note, contactedAt, followUpAt, now, existing.id)
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO outreach_cases (
         company, job_id, job_title, job_url, job_location, status,
         contact_name, contact_title, contact_email, contact_email_status,
         contact_linkedin, research_attempts, next_action_at, sent_at,
         contact_method, contacted_manually_at, manual_contact_note,
         follow_up_at, outcome, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'awaiting_reply', ?, ?)`,
    )
      .bind(
        company,
        jobId,
        String(job.title),
        String(job.url),
        (job.location as string) ?? null,
        (job.contact_name as string) ?? null,
        (job.contact_title as string) ?? null,
        (job.contact_email as string) ?? null,
        (job.contact_email_status as string) ?? null,
        (job.contact_linkedin_url as string) ?? null,
        followUpAt,
        contactedAt,
        method,
        contactedAt,
        note,
        followUpAt,
        now,
        now,
      )
      .run();
  }
  await env.DB.prepare(
    `INSERT INTO outreach_follow_up_audit
       (case_id, action, actor, channel, outcome, created_at)
     SELECT id, 'manual_contact_logged', ?, ?, 'awaiting_reply', ?
     FROM outreach_cases WHERE company = ? AND job_id = ?`,
  )
    .bind(actor, method, now, company, jobId)
    .run();
  return { ok: true, followUpAt };
}

interface ContactInput {
  name: string | null;
  title: string | null;
  email: string | null;
  emailStatus: ContactEmailStatus | null;
  linkedInUrl: string | null;
}

interface CompanyInput {
  kind: CatalogKind;
  displayName: string;
  provider: Provider | null;
  identifier: string | null;
  careersUrl: string | null;
  watchlistUrl: string | null;
  companyDomain: string | null;
  contact: ContactInput;
  alertExisting: boolean;
  revision: number | null;
}

interface SecondaryContactInput extends ContactInput {
  revision: number | null;
}

interface FeedValidation {
  jobs: Job[];
  matchingJobs: Job[];
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_MUTATION_BODY_BYTES = 32 * 1024;
const HOST_PROVIDERS = new Set<Provider>([
  "icims",
  "island",
  "miro",
  "oracle",
  "phenom",
  "radancy",
  "successfactors",
  "teamtailor",
  "workday",
]);

function mutationValue(
  value: unknown,
  label: string,
  maxLength: number,
  required = false,
): string | null {
  if (value === null || value === undefined || value === "") {
    if (required) {
      throw new CatalogMutationError(`${label} is required`, 400);
    }
    return null;
  }
  if (typeof value !== "string") {
    throw new CatalogMutationError(`${label} must be text`, 400);
  }
  const normalized = value.trim();
  if (!normalized && required) {
    throw new CatalogMutationError(`${label} is required`, 400);
  }
  if (normalized.length > maxLength) {
    throw new CatalogMutationError(`${label} is too long`, 400);
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new CatalogMutationError(`${label} contains invalid characters`, 400);
  }
  return normalized || null;
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CatalogMutationError("request body must be an object", 400);
  }
  return value as Record<string, unknown>;
}

function optionalRevision(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || Number(value) < 1) {
    throw new CatalogMutationError("revision must be a positive integer", 400);
  }
  return Number(value);
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") {
    throw new CatalogMutationError("alertExisting must be true or false", 400);
  }
  return value;
}

function contactInput(value: unknown): ContactInput {
  const raw = value === undefined || value === null ? {} : objectBody(value);
  const name = mutationValue(raw.name, "Contact name", 160);
  const title = mutationValue(raw.title, "Contact title", 240);
  const email = mutationValue(raw.email, "Contact email", 320);
  if (email && !EMAIL_PATTERN.test(email)) {
    throw new CatalogMutationError("Contact email is not valid", 400);
  }
  const rawStatus = raw.emailStatus;
  const emailStatus =
    rawStatus === null || rawStatus === undefined || rawStatus === ""
      ? email
        ? "unverified"
        : null
      : rawStatus;
  if (
    emailStatus !== null &&
    emailStatus !== "unverified" &&
    emailStatus !== "valid" &&
    emailStatus !== "user_verified"
  ) {
    throw new CatalogMutationError("Contact email status is not supported", 400);
  }
  if (!email && emailStatus) {
    throw new CatalogMutationError(
      "Contact email status requires an email address",
      400,
    );
  }
  const linkedInRaw = mutationValue(raw.linkedInUrl, "Contact LinkedIn URL", 1000);
  const linkedInUrl = linkedInRaw
    ? validatePublicHttpsUrl(linkedInRaw, "Contact LinkedIn URL")
    : null;
  if (
    linkedInUrl &&
    !["linkedin.com", "www.linkedin.com"].includes(
      new URL(linkedInUrl).hostname.toLowerCase(),
    )
  ) {
    throw new CatalogMutationError(
      "Contact LinkedIn URL must use linkedin.com",
      400,
    );
  }
  return { name, title, email, emailStatus, linkedInUrl };
}

function companyDomainValue(value: unknown): string | null {
  const raw = mutationValue(value, "Company email domain", 253);
  if (!raw) return null;
  const normalized = raw
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");
  if (normalized.includes("/") || normalized.includes("@")) {
    throw new CatalogMutationError(
      "Company email domain must be a hostname such as example.com",
      400,
    );
  }
  validatePublicHostname(normalized);
  return normalized;
}

function providerValue(value: unknown): Provider {
  if (typeof value !== "string" || !PROVIDERS.includes(value as Provider)) {
    throw new CatalogMutationError("Select a supported ATS provider", 400);
  }
  return value as Provider;
}

function configuredWorkerHost(env: DashboardEnv): string | null {
  const raw = env.PUBLIC_BASE_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function validatePublicHostname(
  hostname: string,
  blockedHosts: readonly string[] = [],
): void {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (
    !normalized ||
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".test") ||
    normalized.endsWith(".invalid") ||
    normalized.endsWith(".example") ||
    blockedHosts.includes(normalized) ||
    normalized.includes(":") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized) ||
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(normalized) ||
    !normalized.includes(".")
  ) {
    throw new CatalogMutationError("Only public HTTPS hosts are allowed", 400);
  }
}

export function validatePublicHttpsUrl(
  raw: string,
  label = "URL",
  blockedHosts: readonly string[] = [],
): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new CatalogMutationError(`${label} is not valid`, 400);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    (parsed.port && parsed.port !== "443")
  ) {
    throw new CatalogMutationError(
      `${label} must be a public HTTPS address`,
      400,
    );
  }
  validatePublicHostname(parsed.hostname, blockedHosts);
  return parsed.toString();
}

function validateProviderIdentifier(
  provider: Provider,
  rawIdentifier: string,
  blockedHosts: readonly string[] = [],
): string {
  const identifier = rawIdentifier.trim();
  if (
    !identifier ||
    identifier.length > 500 ||
    /[\u0000-\u001f\u007f\\@?#]/.test(identifier) ||
    identifier.includes("://") ||
    identifier.includes("..")
  ) {
    throw new CatalogMutationError("ATS identifier is not valid", 400);
  }

  if (HOST_PROVIDERS.has(provider)) {
    const hostParts =
      provider === "workday" ||
      provider === "oracle" ||
      provider === "phenom"
        ? identifier.split("|").filter((part) => part.includes("."))
        : provider === "icims"
          ? identifier.split(",")
          : [identifier];
    if (hostParts.length === 0) {
      throw new CatalogMutationError(
        "ATS identifier is missing its public host",
        400,
      );
    }
    for (const host of hostParts) {
      validatePublicHostname(host, blockedHosts);
    }
  }
  return identifier;
}

function parseCompanyInput(
  value: unknown,
  requireRevision: boolean,
  blockedHosts: readonly string[] = [],
): CompanyInput {
  const raw = objectBody(value);
  if (raw.kind !== "feed" && raw.kind !== "watchlist") {
    throw new CatalogMutationError("Company type must be feed or watchlist", 400);
  }
  const displayName = mutationValue(
    raw.displayName,
    "Company name",
    160,
    true,
  ) as string;
  const revision = optionalRevision(raw.revision);
  if (requireRevision && revision === null) {
    throw new CatalogMutationError("revision is required", 400);
  }

  if (raw.kind === "feed") {
    const provider = providerValue(raw.provider);
    const identifierRaw = mutationValue(
      raw.identifier,
      "ATS identifier",
      500,
      true,
    ) as string;
    const careersUrlRaw = mutationValue(raw.careersUrl, "Careers URL", 1000);
    return {
      kind: "feed",
      displayName,
      provider,
      identifier: validateProviderIdentifier(provider, identifierRaw, blockedHosts),
      careersUrl: careersUrlRaw
        ? validatePublicHttpsUrl(careersUrlRaw, "Careers URL", blockedHosts)
        : null,
      watchlistUrl: null,
      companyDomain: companyDomainValue(raw.companyDomain),
      contact: contactInput(raw.contact),
      alertExisting: booleanValue(raw.alertExisting, false),
      revision,
    };
  }

  const watchlistUrlRaw = mutationValue(
    raw.watchlistUrl,
    "Career page URL",
    1000,
    true,
  ) as string;
  return {
    kind: "watchlist",
    displayName,
    provider: null,
    identifier: null,
    careersUrl: null,
    watchlistUrl: validatePublicHttpsUrl(
      watchlistUrlRaw,
      "Career page URL",
      blockedHosts,
    ),
    companyDomain: companyDomainValue(raw.companyDomain),
    contact: contactInput(raw.contact),
    alertExisting: false,
    revision,
  };
}

function parseSecondaryContactInput(
  value: unknown,
  requireRevision: boolean,
): SecondaryContactInput {
  const raw = objectBody(value);
  const contact = contactInput(raw);
  if (!contact.name) {
    throw new CatalogMutationError("Contact name is required", 400);
  }
  const revision = optionalRevision(raw.revision);
  if (requireRevision && revision === null) {
    throw new CatalogMutationError("revision is required", 400);
  }
  return { ...contact, revision };
}

async function parsedJson(request: Request): Promise<unknown> {
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_MUTATION_BODY_BYTES) {
    throw new CatalogMutationError("request body is too large", 413);
  }
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new CatalogMutationError("request body is not valid JSON", 400);
  }
}

function actorLabel(actor: string): string {
  return actor.toLowerCase().slice(0, 320);
}

function auditStatement(
  env: DashboardEnv,
  actor: string,
  action: string,
  entityType: string,
  entityKey: string,
  before: unknown,
  after: unknown,
  now: number,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO catalog_audit_log (
       actor, action, entity_type, entity_key, before_json, after_json, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    actorLabel(actor),
    action,
    entityType,
    entityKey,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    now,
  );
}

function guardedAuditStatement(
  env: DashboardEnv,
  actor: string,
  action: string,
  entityType: string,
  entityKey: string,
  before: unknown,
  after: unknown,
  now: number,
  guardTable: "companies" | "watchlist_pages" | "secondary_contacts",
  guardKey: string | number,
  guardRevision: number,
): D1PreparedStatement {
  const keyColumn = guardTable === "secondary_contacts" ? "id" : "name";
  return env.DB.prepare(
    `INSERT INTO catalog_audit_log (
       actor, action, entity_type, entity_key, before_json, after_json, created_at
     )
     SELECT ?, ?, ?, ?, ?, ?, ?
     WHERE EXISTS (
       SELECT 1 FROM ${guardTable}
       WHERE ${keyColumn} = ? AND revision = ?
     )`,
  ).bind(
    actorLabel(actor),
    action,
    entityType,
    entityKey,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    now,
    guardKey,
    guardRevision,
  );
}

async function ensureDisplayNameAvailable(
  env: DashboardEnv,
  displayName: string,
  excludingKey?: string,
): Promise<void> {
  const conflict = await env.DB.prepare(
    `SELECT source_name FROM (
       SELECT name AS source_name
       FROM companies
       WHERE archived_at IS NULL AND display_name = ? COLLATE NOCASE
       UNION ALL
       SELECT name AS source_name
       FROM watchlist_pages
       WHERE archived_at IS NULL AND display_name = ? COLLATE NOCASE
     )
     WHERE source_name <> ?
     LIMIT 1`,
  )
    .bind(displayName, displayName, excludingKey ?? "")
    .first();
  if (conflict) {
    throw new CatalogMutationError(
      "An active employer already uses that name",
      409,
    );
  }
}

async function validateFeed(
  input: CompanyInput,
  env: DashboardEnv,
): Promise<FeedValidation> {
  if (input.kind !== "feed" || !input.provider || !input.identifier) {
    throw new CatalogMutationError("Feed details are incomplete", 400);
  }
  let jobs: Job[];
  try {
    jobs = await fetchJobs({
      name: input.displayName,
      provider: input.provider,
      identifier: input.identifier,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown feed error";
    throw new CatalogMutationError(
      `Feed validation failed: ${reason.slice(0, 300)}`,
      422,
    );
  }
  const targetLocations = await getTargetLocations(env);
  return {
    jobs,
    matchingJobs: jobs.filter(
      (job) =>
        titleMatches(job.title) &&
        locationMatches(job.location, targetLocations),
    ),
  };
}

async function validateWatchlist(
  url: string,
  blockedHosts: readonly string[] = [],
): Promise<void> {
  let currentUrl = validatePublicHttpsUrl(
    url,
    "Career page URL",
    blockedHosts,
  );
  for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
    let response: Response;
    try {
      response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new CatalogMutationError("Career page could not be reached", 422);
    }

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.has("location")
    ) {
      const location = response.headers.get("location") as string;
      await response.body?.cancel();
      currentUrl = validatePublicHttpsUrl(
        new URL(location, currentUrl).toString(),
        "Redirected career page URL",
        blockedHosts,
      );
      continue;
    }

    await response.body?.cancel();
    if (!response.ok) {
      throw new CatalogMutationError(
        `Career page returned HTTP ${response.status}`,
        422,
      );
    }
    validatePublicHttpsUrl(
      response.url || currentUrl,
      "Final career page URL",
      blockedHosts,
    );
    return;
  }
  throw new CatalogMutationError("Career page redirected too many times", 422);
}

function suppressionStatements(
  env: DashboardEnv,
  companyKey: string,
  jobs: readonly Job[],
  now: number,
  requiredRevision?: number,
): D1PreparedStatement[] {
  return jobs
    .filter((job) => Boolean(job.id))
    .map((job) => {
      if (requiredRevision === undefined) {
        return env.DB.prepare(
          `INSERT OR IGNORE INTO job_suppressions (
             company, job_id, title, location, url, reason,
             created_at, last_observed_at
           ) VALUES (?, ?, ?, ?, ?, 'present_when_monitoring_enabled', ?, ?)`,
        ).bind(
          companyKey,
          job.id,
          job.title,
          job.location ?? null,
          job.url,
          now,
          now,
        );
      }
      return env.DB.prepare(
        `INSERT OR IGNORE INTO job_suppressions (
           company, job_id, title, location, url, reason,
           created_at, last_observed_at
         )
         SELECT ?, ?, ?, ?, ?, 'present_when_monitoring_enabled', ?, ?
         WHERE EXISTS (
           SELECT 1 FROM companies WHERE name = ? AND revision = ?
         )`,
      ).bind(
        companyKey,
        job.id,
        job.title,
        job.location ?? null,
        job.url,
        now,
        now,
        companyKey,
        requiredRevision,
      );
    });
}

function snapshotCompany(
  row: Record<string, unknown>,
  kind: CatalogKind,
): Record<string, unknown> {
  return {
    kind,
    key: row.name,
    displayName: row.display_name,
    provider: row.provider ?? null,
    identifier: row.identifier ?? null,
    careersUrl: row.careers_url ?? null,
    watchlistUrl: row.url ?? null,
    contact: {
      name: row.contact_name ?? null,
      title: row.contact_title ?? null,
      email: row.contact_email ?? null,
      emailStatus: row.contact_email_status ?? null,
      linkedInUrl: row.contact_linkedin_url ?? null,
    },
    companyDomain: row.company_domain ?? null,
    enabled: Number(row.enabled) === 1,
    archivedAt: row.archived_at ?? null,
    revision: Number(row.revision),
  };
}

async function sourceRow(
  env: DashboardEnv,
  key: string,
): Promise<{ kind: CatalogKind; row: Record<string, unknown> } | null> {
  const company = await env.DB.prepare(
    `SELECT name, display_name, provider, identifier, careers_url,
            contact_name, contact_title, contact_email, contact_email_status,
            contact_linkedin_url, company_domain,
            enabled, archived_at, revision
     FROM companies WHERE name = ?`,
  )
    .bind(key)
    .first<Record<string, unknown>>();
  if (company) return { kind: "feed", row: company };
  const watchlist = await env.DB.prepare(
    `SELECT name, display_name, url, contact_name, contact_title, contact_email,
            contact_email_status, contact_linkedin_url, company_domain,
            enabled, archived_at, revision
     FROM watchlist_pages WHERE name = ?`,
  )
    .bind(key)
    .first<Record<string, unknown>>();
  return watchlist ? { kind: "watchlist", row: watchlist } : null;
}

function ensureVerificationStatusIntegrity(
  current: Record<string, unknown>,
  input: CompanyInput,
): void {
  if (
    input.contact.emailStatus === "valid" &&
    !(
      current.contact_email_status === "valid" &&
      current.contact_email === input.contact.email
    )
  ) {
    throw new CatalogMutationError(
      "Only a verification integration can mark a changed address as provider verified",
      400,
    );
  }
}

export async function validateCatalogSource(
  request: Request,
  env: DashboardEnv,
): Promise<Record<string, unknown>> {
  const blockedHosts = [configuredWorkerHost(env)].filter(
    (host): host is string => Boolean(host),
  );
  const input = parseCompanyInput(await parsedJson(request), false, blockedHosts);
  if (input.kind === "feed") {
    const validation = await validateFeed(input, env);
    return {
      ok: true,
      kind: input.kind,
      jobsFound: validation.jobs.length,
      matchingJobs: validation.matchingJobs.length,
    };
  }
  await validateWatchlist(input.watchlistUrl as string, blockedHosts);
  return { ok: true, kind: input.kind };
}

export async function createCatalogSource(
  request: Request,
  env: DashboardEnv,
  actor: string,
): Promise<Record<string, unknown>> {
  const blockedHosts = [configuredWorkerHost(env)].filter(
    (host): host is string => Boolean(host),
  );
  const input = parseCompanyInput(await parsedJson(request), false, blockedHosts);
  await ensureDisplayNameAvailable(env, input.displayName);
  if (input.contact.emailStatus === "valid") {
    throw new CatalogMutationError(
      "New addresses can be marked inferred or user verified; provider verification comes from an integration",
      400,
    );
  }

  const now = Date.now();
  const key = `dashboard:${crypto.randomUUID()}`;
  let validation: FeedValidation | null = null;
  if (input.kind === "feed") {
    validation = await validateFeed(input, env);
  } else {
    await validateWatchlist(input.watchlistUrl as string, blockedHosts);
  }

  const after = {
    kind: input.kind,
    key,
    displayName: input.displayName,
    provider: input.provider,
    identifier: input.identifier,
    careersUrl: input.careersUrl,
    watchlistUrl: input.watchlistUrl,
    contact: input.contact,
    companyDomain: input.companyDomain,
    enabled: true,
    archivedAt: null,
    revision: 1,
  };
  const statements: D1PreparedStatement[] = [];
  if (input.kind === "feed") {
    statements.push(
      env.DB.prepare(
        `INSERT INTO companies (
           name, display_name, provider, identifier, careers_url,
           contact_name, contact_title, contact_email, contact_email_status,
           contact_linkedin_url, company_domain,
           enabled, next_check_at, source_origin, dashboard_managed,
           revision, created_at, updated_at, updated_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'dashboard', 1, 1, ?, ?, ?)`,
      ).bind(
        key,
        input.displayName,
        input.provider,
        input.identifier,
        input.careersUrl,
        input.contact.name,
        input.contact.title,
        input.contact.email,
        input.contact.emailStatus,
        input.contact.linkedInUrl,
        input.companyDomain,
        now,
        now,
        now,
        actorLabel(actor),
      ),
    );
    if (!input.alertExisting && validation) {
      statements.push(
        ...suppressionStatements(env, key, validation.matchingJobs, now),
      );
    }
  } else {
    statements.push(
      env.DB.prepare(
        `INSERT INTO watchlist_pages (
           name, display_name, url, contact_name, contact_title, contact_email,
           contact_email_status, contact_linkedin_url, company_domain,
           enabled, next_check_at, source_origin,
           dashboard_managed, revision, created_at, updated_at, updated_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'dashboard', 1, 1, ?, ?, ?)`,
      ).bind(
        key,
        input.displayName,
        input.watchlistUrl,
        input.contact.name,
        input.contact.title,
        input.contact.email,
        input.contact.emailStatus,
        input.contact.linkedInUrl,
        input.companyDomain,
        now,
        now,
        now,
        actorLabel(actor),
      ),
    );
  }
  statements.push(
    auditStatement(
      env,
      actor,
      "create",
      input.kind,
      key,
      null,
      after,
      now,
    ),
  );
  await env.DB.batch(statements);
  return {
    ok: true,
    key,
    kind: input.kind,
    jobsFound: validation?.jobs.length ?? null,
    matchingJobsSuppressed:
      input.kind === "feed" && !input.alertExisting
        ? validation?.matchingJobs.length ?? 0
        : 0,
  };
}

export async function addEmployerFromDirectory(
  env: DashboardEnv,
  actor: string,
  directoryKey: string,
): Promise<Record<string, unknown>> {
  const entry = await env.DB.prepare(
    `SELECT directory_key, display_name, source_type, provider, identifier,
            careers_url, watchlist_url
     FROM employer_directory
     WHERE directory_key = ? AND enabled = 1`,
  )
    .bind(directoryKey)
    .first<Record<string, unknown>>();
  if (!entry) {
    throw new CatalogMutationError("Directory employer not found", 404);
  }
  const sourceType = entry.source_type === "watchlist" ? "watchlist" : "company";
  const table = sourceType === "company" ? "companies" : "watchlist_pages";
  const existing = await env.DB.prepare(
    `SELECT name, archived_at, revision FROM ${table}
     WHERE display_name = ? COLLATE NOCASE LIMIT 1`,
  )
    .bind(entry.display_name)
    .first<Record<string, unknown>>();
  const now = Date.now();
  if (existing) {
    if (existing.archived_at === null) {
      return { ok: true, key: String(existing.name), alreadyMonitoring: true };
    }
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE ${table}
         SET archived_at = NULL, enabled = 1, next_check_at = ?,
             revision = revision + 1, updated_at = ?, updated_by = ?
         WHERE name = ?`,
      ).bind(now, now, actorLabel(actor), existing.name),
      auditStatement(
        env,
        actor,
        "directory_restore",
        sourceType,
        String(existing.name),
        { archivedAt: existing.archived_at },
        { archivedAt: null, directoryKey },
        now,
      ),
    ]);
    return { ok: true, key: String(existing.name), restored: true };
  }

  const key = directoryKey.slice(directoryKey.indexOf(":") + 1);
  if (sourceType === "company") {
    if (!entry.provider || !entry.identifier) {
      throw new CatalogMutationError("Directory feed is incomplete", 409);
    }
    await env.DB.prepare(
      `INSERT INTO companies (
         name, display_name, provider, identifier, careers_url, enabled,
         next_check_at, source_origin, dashboard_managed, revision,
         created_at, updated_at, updated_by
       ) VALUES (?, ?, ?, ?, ?, 1, ?, 'dashboard', 1, 1, ?, ?, ?)`,
    )
      .bind(
        key,
        entry.display_name,
        entry.provider,
        entry.identifier,
        entry.careers_url ?? null,
        now,
        now,
        now,
        actorLabel(actor),
      )
      .run();
  } else {
    if (!entry.watchlist_url) {
      throw new CatalogMutationError("Directory watchlist is incomplete", 409);
    }
    await env.DB.prepare(
      `INSERT INTO watchlist_pages (
         name, display_name, url, enabled, next_check_at, source_origin,
         dashboard_managed, revision, created_at, updated_at, updated_by
       ) VALUES (?, ?, ?, 1, ?, 'dashboard', 1, 1, ?, ?, ?)`,
    )
      .bind(
        key,
        entry.display_name,
        entry.watchlist_url,
        now,
        now,
        now,
        actorLabel(actor),
      )
      .run();
  }
  await auditStatement(
    env,
    actor,
    "directory_add",
    sourceType,
    key,
    null,
    { directoryKey, displayName: entry.display_name },
    now,
  ).run();
  return { ok: true, key, created: true };
}

export async function updateCatalogSource(
  request: Request,
  env: DashboardEnv,
  actor: string,
  key: string,
): Promise<Record<string, unknown>> {
  const blockedHosts = [configuredWorkerHost(env)].filter(
    (host): host is string => Boolean(host),
  );
  const input = parseCompanyInput(await parsedJson(request), true, blockedHosts);
  const current = await sourceRow(env, key);
  if (!current) {
    throw new CatalogMutationError("Employer not found", 404);
  }
  if (current.kind !== input.kind) {
    throw new CatalogMutationError(
      "Employer type cannot be changed in place; archive it and add a replacement",
      409,
    );
  }
  await ensureDisplayNameAvailable(env, input.displayName, key);
  ensureVerificationStatusIntegrity(current.row, input);

  const now = Date.now();
  const before = snapshotCompany(current.row, current.kind);
  let validation: FeedValidation | null = null;
  const sourceChanged =
    current.kind === "feed"
      ? current.row.provider !== input.provider ||
        current.row.identifier !== input.identifier
      : current.row.url !== input.watchlistUrl;
  if (sourceChanged && input.kind === "feed") {
    validation = await validateFeed(input, env);
  }
  if (sourceChanged && input.kind === "watchlist") {
    await validateWatchlist(input.watchlistUrl as string, blockedHosts);
  }

  const after = {
    ...before,
    displayName: input.displayName,
    provider: input.provider,
    identifier: input.identifier,
    careersUrl: input.careersUrl,
    watchlistUrl: input.watchlistUrl,
    contact: input.contact,
    companyDomain: input.companyDomain,
    revision: (input.revision as number) + 1,
  };
  const update =
    input.kind === "feed"
      ? env.DB.prepare(
          `UPDATE companies
           SET display_name = ?, provider = ?, identifier = ?, careers_url = ?,
               contact_name = ?, contact_title = ?, contact_email = ?,
               contact_email_status = ?, contact_linkedin_url = ?,
               company_domain = ?, dashboard_managed = 1,
               revision = revision + 1, updated_at = ?, updated_by = ?,
               consecutive_failures = CASE WHEN ? = 1 THEN 0 ELSE consecutive_failures END,
               last_error = CASE WHEN ? = 1 THEN NULL ELSE last_error END,
               last_checked_at = CASE WHEN ? = 1 THEN NULL ELSE last_checked_at END,
               last_success_at = CASE WHEN ? = 1 THEN NULL ELSE last_success_at END,
               coverage_baseline_count = CASE WHEN ? = 1 THEN NULL ELSE coverage_baseline_count END,
               coverage_suspicious_count = CASE WHEN ? = 1 THEN 0 ELSE coverage_suspicious_count END,
               next_check_at = CASE WHEN ? = 1 THEN ? ELSE next_check_at END
           WHERE name = ? AND revision = ?`,
        ).bind(
          input.displayName,
          input.provider,
          input.identifier,
          input.careersUrl,
          input.contact.name,
          input.contact.title,
          input.contact.email,
          input.contact.emailStatus,
          input.contact.linkedInUrl,
          input.companyDomain,
          now,
          actorLabel(actor),
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          now,
          key,
          input.revision,
        )
      : env.DB.prepare(
          `UPDATE watchlist_pages
           SET display_name = ?, url = ?, contact_name = ?, contact_title = ?,
               contact_email = ?, contact_email_status = ?,
               contact_linkedin_url = ?, company_domain = ?,
               dashboard_managed = 1, revision = revision + 1,
               updated_at = ?, updated_by = ?,
               content_hash = CASE WHEN ? = 1 THEN NULL ELSE content_hash END,
               consecutive_failures = CASE WHEN ? = 1 THEN 0 ELSE consecutive_failures END,
               last_error = CASE WHEN ? = 1 THEN NULL ELSE last_error END,
               last_checked_at = CASE WHEN ? = 1 THEN NULL ELSE last_checked_at END,
               last_changed_at = CASE WHEN ? = 1 THEN NULL ELSE last_changed_at END,
               coverage_baseline_size = CASE WHEN ? = 1 THEN NULL ELSE coverage_baseline_size END,
               coverage_suspicious_count = CASE WHEN ? = 1 THEN 0 ELSE coverage_suspicious_count END,
               next_check_at = CASE WHEN ? = 1 THEN ? ELSE next_check_at END
           WHERE name = ? AND revision = ?`,
        ).bind(
          input.displayName,
          input.watchlistUrl,
          input.contact.name,
          input.contact.title,
          input.contact.email,
          input.contact.emailStatus,
          input.contact.linkedInUrl,
          input.companyDomain,
          now,
          actorLabel(actor),
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          sourceChanged ? 1 : 0,
          now,
          key,
          input.revision,
        );

  const statements = [update];
  if (sourceChanged && input.kind === "feed") {
    statements.push(
      env.DB.prepare(
        `DELETE FROM job_suppressions
         WHERE company = ?
           AND EXISTS (
             SELECT 1 FROM companies WHERE name = ? AND revision = ?
           )`,
      ).bind(
        key,
        key,
        (input.revision as number) + 1,
      ),
    );
  }
  if (
    sourceChanged &&
    input.kind === "feed" &&
    !input.alertExisting &&
    validation
  ) {
    statements.push(
      ...suppressionStatements(
        env,
        key,
        validation.matchingJobs,
        now,
        (input.revision as number) + 1,
      ),
    );
  }
  if (sourceChanged) {
    statements.push(
      env.DB.prepare(
        `UPDATE coverage_incidents
         SET status = 'resolved', resolved_at = ?, last_detected_at = ?
         WHERE source_type = ? AND source_name = ? AND status = 'open'
           AND EXISTS (
             SELECT 1 FROM ${
               input.kind === "feed" ? "companies" : "watchlist_pages"
             }
             WHERE name = ? AND revision = ?
           )`,
      ).bind(
        now,
        now,
        input.kind === "feed" ? "company" : "watchlist",
        key,
        key,
        (input.revision as number) + 1,
      ),
    );
  }
  statements.push(
    guardedAuditStatement(
      env,
      actor,
      "update",
      input.kind,
      key,
      before,
      after,
      now,
      input.kind === "feed" ? "companies" : "watchlist_pages",
      key,
      (input.revision as number) + 1,
    ),
  );
  const results = await env.DB.batch(statements);
  if ((results[0]?.meta.changes ?? 0) !== 1) {
    throw new CatalogMutationError(
      "This employer changed in another session; reload and try again",
      409,
    );
  }
  return {
    ok: true,
    revision: (input.revision as number) + 1,
    jobsFound: validation?.jobs.length ?? null,
    matchingJobsSuppressed:
      sourceChanged && input.kind === "feed" && !input.alertExisting
        ? validation?.matchingJobs.length ?? 0
        : 0,
  };
}

export async function setCatalogSourceArchived(
  request: Request,
  env: DashboardEnv,
  actor: string,
  key: string,
  archived: boolean,
): Promise<Record<string, unknown>> {
  const body = objectBody(await parsedJson(request));
  const revision = optionalRevision(body.revision);
  if (revision === null) {
    throw new CatalogMutationError("revision is required", 400);
  }
  const current = await sourceRow(env, key);
  if (!current) {
    throw new CatalogMutationError("Employer not found", 404);
  }
  const now = Date.now();
  const before = snapshotCompany(current.row, current.kind);
  const after = {
    ...before,
    enabled: !archived,
    archivedAt: archived ? now : null,
    revision: revision + 1,
  };
  const table = current.kind === "feed" ? "companies" : "watchlist_pages";
  const update = env.DB.prepare(
    `UPDATE ${table}
     SET enabled = ?, archived_at = ?, dashboard_managed = 1,
         revision = revision + 1, updated_at = ?, updated_by = ?,
         next_check_at = CASE WHEN ? = 1 THEN ? ELSE next_check_at END
     WHERE name = ? AND revision = ?`,
  ).bind(
    archived ? 0 : 1,
    archived ? now : null,
    now,
    actorLabel(actor),
    archived ? 0 : 1,
    now,
    key,
    revision,
  );
  const guardRevision = revision + 1;
  const statements: D1PreparedStatement[] = [update];
  if (archived) {
    if (current.kind === "feed") {
      statements.push(
        env.DB.prepare(
          `UPDATE alert_outbox
           SET status = 'cancelled', next_attempt_at = ?, updated_at = ?,
               last_error = 'Employer archived from dashboard'
           WHERE company = ? AND status IN ('pending', 'processing')
             AND EXISTS (
               SELECT 1 FROM companies WHERE name = ? AND revision = ?
             )`,
        ).bind(now, now, key, key, guardRevision),
      );
    }
    statements.push(
      env.DB.prepare(
        `UPDATE coverage_incidents
         SET status = 'resolved', resolved_at = ?, last_detected_at = ?
         WHERE source_type = ? AND source_name = ? AND status = 'open'
           AND EXISTS (
             SELECT 1 FROM ${table} WHERE name = ? AND revision = ?
           )`,
      ).bind(
        now,
        now,
        current.kind === "feed" ? "company" : "watchlist",
        key,
        key,
        guardRevision,
      ),
    );
  }
  statements.push(
    guardedAuditStatement(
      env,
      actor,
      archived ? "archive" : "restore",
      current.kind,
      key,
      before,
      after,
      now,
      table,
      key,
      guardRevision,
    ),
  );
  const results = await env.DB.batch(statements);
  if ((results[0]?.meta.changes ?? 0) !== 1) {
    throw new CatalogMutationError(
      "This employer changed in another session; reload and try again",
      409,
    );
  }
  return { ok: true, revision: revision + 1 };
}

export async function createSecondaryContact(
  request: Request,
  env: DashboardEnv,
  actor: string,
  key: string,
): Promise<Record<string, unknown>> {
  const input = parseSecondaryContactInput(await parsedJson(request), false);
  if (input.emailStatus === "valid") {
    throw new CatalogMutationError(
      "New addresses can be marked inferred or user verified; provider verification comes from an integration",
      400,
    );
  }
  const source = await sourceRow(env, key);
  if (!source) {
    throw new CatalogMutationError("Employer not found", 404);
  }
  const now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO secondary_contacts (
         source_type, source_name, contact_name, contact_title, contact_email,
         contact_email_status, contact_linkedin_url, revision, created_at,
         updated_at, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    ).bind(
      source.kind === "feed" ? "company" : "watchlist",
      key,
      input.name,
      input.title,
      input.email,
      input.emailStatus,
      input.linkedInUrl,
      now,
      now,
      actorLabel(actor),
    ),
    auditStatement(
      env,
      actor,
      "secondary_contact_create",
      "secondary_contact",
      key,
      null,
      { sourceKey: key, ...input, revision: 1 },
      now,
    ),
  ]);
  const id = Number(results[0]?.meta.last_row_id);
  return { ok: true, id, revision: 1 };
}

async function secondaryContactRow(
  env: DashboardEnv,
  key: string,
  id: number,
): Promise<Record<string, unknown> | null> {
  return env.DB.prepare(
    `SELECT id, source_type, source_name, contact_name, contact_title,
            contact_email, contact_email_status, contact_linkedin_url,
            archived_at, revision
     FROM secondary_contacts
     WHERE id = ? AND source_name = ?`,
  )
    .bind(id, key)
    .first<Record<string, unknown>>();
}

export async function updateSecondaryContact(
  request: Request,
  env: DashboardEnv,
  actor: string,
  key: string,
  id: number,
): Promise<Record<string, unknown>> {
  const input = parseSecondaryContactInput(await parsedJson(request), true);
  const current = await secondaryContactRow(env, key, id);
  if (!current) {
    throw new CatalogMutationError("Secondary contact not found", 404);
  }
  if (
    input.emailStatus === "valid" &&
    !(
      current.contact_email_status === "valid" &&
      current.contact_email === input.email
    )
  ) {
    throw new CatalogMutationError(
      "Only a verification integration can mark a changed address as provider verified",
      400,
    );
  }
  const now = Date.now();
  const before = { ...current };
  const after = {
    ...before,
    contact_name: input.name,
    contact_title: input.title,
    contact_email: input.email,
    contact_email_status: input.emailStatus,
    contact_linkedin_url: input.linkedInUrl,
    revision: (input.revision as number) + 1,
  };
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE secondary_contacts
       SET contact_name = ?, contact_title = ?, contact_email = ?,
           contact_email_status = ?, contact_linkedin_url = ?,
           revision = revision + 1,
           updated_at = ?, updated_by = ?
       WHERE id = ? AND source_name = ? AND revision = ?`,
    ).bind(
      input.name,
      input.title,
      input.email,
      input.emailStatus,
      input.linkedInUrl,
      now,
      actorLabel(actor),
      id,
      key,
      input.revision,
    ),
    guardedAuditStatement(
      env,
      actor,
      "secondary_contact_update",
      "secondary_contact",
      key,
      before,
      after,
      now,
      "secondary_contacts",
      id,
      (input.revision as number) + 1,
    ),
  ]);
  if ((results[0]?.meta.changes ?? 0) !== 1) {
    throw new CatalogMutationError(
      "This contact changed in another session; reload and try again",
      409,
    );
  }
  return { ok: true, revision: (input.revision as number) + 1 };
}

export async function archiveSecondaryContact(
  request: Request,
  env: DashboardEnv,
  actor: string,
  key: string,
  id: number,
): Promise<Record<string, unknown>> {
  const body = objectBody(await parsedJson(request));
  const revision = optionalRevision(body.revision);
  if (revision === null) {
    throw new CatalogMutationError("revision is required", 400);
  }
  const current = await secondaryContactRow(env, key, id);
  if (!current) {
    throw new CatalogMutationError("Secondary contact not found", 404);
  }
  const now = Date.now();
  const after = { ...current, archived_at: now, revision: revision + 1 };
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE secondary_contacts
       SET archived_at = ?, revision = revision + 1,
           updated_at = ?, updated_by = ?
       WHERE id = ? AND source_name = ? AND revision = ?`,
    ).bind(now, now, actorLabel(actor), id, key, revision),
    guardedAuditStatement(
      env,
      actor,
      "secondary_contact_archive",
      "secondary_contact",
      key,
      current,
      after,
      now,
      "secondary_contacts",
      id,
      revision + 1,
    ),
  ]);
  if ((results[0]?.meta.changes ?? 0) !== 1) {
    throw new CatalogMutationError(
      "This contact changed in another session; reload and try again",
      409,
    );
  }
  return { ok: true, revision: revision + 1 };
}

export async function exportCatalog(
  env: DashboardEnv,
): Promise<Record<string, unknown>> {
  const [companies, watchlist, secondaryContacts, targetLocations, audit] =
    await Promise.all([
    env.DB.prepare(
      `SELECT name AS key, display_name, provider, identifier, careers_url,
              contact_name, contact_title, contact_email, contact_email_status,
              enabled, archived_at, revision, source_origin, dashboard_managed,
              created_at, updated_at, updated_by
       FROM companies ORDER BY display_name COLLATE NOCASE`,
    ).all(),
    env.DB.prepare(
      `SELECT name AS key, display_name, url, contact_name, contact_title,
              contact_email, contact_email_status, enabled, archived_at,
              revision, source_origin, dashboard_managed, created_at,
              updated_at, updated_by
       FROM watchlist_pages ORDER BY display_name COLLATE NOCASE`,
    ).all(),
    env.DB.prepare(
      `SELECT id, source_type, source_name, contact_name, contact_title,
              contact_email, contact_email_status, archived_at, revision,
              created_at, updated_at, updated_by
       FROM secondary_contacts ORDER BY source_type, source_name, id`,
    ).all(),
    env.DB.prepare(
      `SELECT kind, label, match_value, created_at, updated_at, updated_by
       FROM target_locations ORDER BY id`,
    ).all(),
    env.DB.prepare(
      `SELECT id, actor, action, entity_type, entity_key, before_json,
              after_json, created_at
       FROM catalog_audit_log ORDER BY id DESC LIMIT 1000`,
    ).all(),
  ]);
  return {
    exportedAt: Date.now(),
    companies: companies.results,
    watchlist: watchlist.results,
    secondaryContacts: secondaryContacts.results,
    targetLocations: targetLocations.results,
    recentAudit: audit.results,
  };
}

export async function replaceTargetLocations(
  request: Request,
  env: DashboardEnv,
  actor: string,
): Promise<{ ok: true; locations: TargetLocation[] }> {
  const raw = objectBody(await parsedJson(request));
  let locations: TargetLocation[];
  try {
    locations = validateTargetLocations(raw.locations);
  } catch (error) {
    throw new CatalogMutationError(
      error instanceof Error ? error.message : "Target locations are invalid",
      400,
    );
  }
  const before = await env.DB.prepare(
    `SELECT kind, label, match_value
     FROM target_locations ORDER BY id`,
  ).all();
  const now = Date.now();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM target_locations"),
    ...locations.map((location) =>
      env.DB.prepare(
        `INSERT INTO target_locations (
          kind, label, match_value, created_at, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        location.kind,
        location.label,
        location.matchValue,
        now,
        now,
        actorLabel(actor),
      ),
    ),
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('target_locations_seeded_v1', '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value,
         updated_at = excluded.updated_at`,
    ).bind(now),
    auditStatement(
      env,
      actor,
      "replace_target_locations",
      "settings",
      "target_locations",
      before.results,
      locations,
      now,
    ),
  ];
  await env.DB.batch(statements);
  return { ok: true, locations };
}
