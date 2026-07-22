import { namesReferToSamePerson } from "./outreach";

export const CONTACT_ENRICHMENT_PROVIDERS = [
  "hunter",
  "wiza",
  "lusha",
  "bettercontact",
  "fullenrich",
] as const;

export type ContactEnrichmentProvider =
  (typeof CONTACT_ENRICHMENT_PROVIDERS)[number];

type SourceType = "company" | "watchlist";
type JobStatus =
  | "queued"
  | "submitted"
  | "complete"
  | "not_found"
  | "failed"
  | "accepted"
  | "rejected"
  | "cancelled";

export interface ContactEnrichmentEnv {
  readonly DB: D1Database;
  readonly CONTACT_ENRICHMENT_MAX_PER_INVOCATION?: string;
  readonly CONTACT_ENRICHMENT_DAILY_LIMIT?: string;
  readonly WIZA_API_KEY?: string;
  readonly LUSHA_API_KEY?: string;
  readonly HUNTER_API_KEY?: string;
  readonly BETTERCONTACT_API_KEY?: string;
  readonly FULLENRICH_API_KEY?: string;
}

interface EnrichmentJobRow {
  id: number;
  source_type: SourceType;
  source_name: string;
  contact_id: number | null;
  provider: ContactEnrichmentProvider;
  status: JobStatus;
  input_name: string;
  input_title: string | null;
  input_email: string | null;
  input_linkedin_url: string | null;
  input_company_domain: string | null;
  source_revision: number;
  request_id: string | null;
  provider_contact_id: string | null;
  attempts: number;
}

interface ProviderResult {
  terminal: boolean;
  found: boolean;
  requestId?: string;
  providerContactId?: string;
  name?: string;
  title?: string;
  email?: string;
  emailStatus?: "valid" | "unverified";
  linkedIn?: string;
  creditsUsed?: number;
  evidence?: string;
  pollDelayMs?: number;
}

class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export class ContactEnrichmentError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const MAX_BODY_BYTES = 16 * 1024;
const RESPONSE_LIMIT_BYTES = 512_000;
const CLAIM_TTL_MS = 5 * 60_000;
const POLL_DELAY_MS = 2 * 60_000;
const MAX_ATTEMPTS = 5;
const DEFAULT_MAX_PER_INVOCATION = 1;
const DEFAULT_DAILY_LIMIT = 10;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERIFIED_PROVIDER_STATUSES = new Set([
  "deliverable",
  "valid",
  "verified",
  "verified_email",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numberOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function validEmail(value: string): boolean {
  return value.length <= 254 && !/[\r\n]/.test(value) && EMAIL_PATTERN.test(value);
}

function providerVerifiedStatus(value: string): boolean {
  return VERIFIED_PROVIDER_STATUSES.has(value.trim().toLowerCase());
}

function retryableNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    error instanceof TypeError;
}

function normalizeDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    ?.replace(/\.$/, "") ?? "";
}

function splitName(value: string): { firstName: string; lastName: string } {
  const parts = value.trim().split(/\s+/);
  const firstName = parts.shift() ?? "";
  return { firstName, lastName: parts.join(" ") };
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function providerConfigured(
  env: ContactEnrichmentEnv,
  provider: ContactEnrichmentProvider,
): boolean {
  switch (provider) {
    case "wiza": return Boolean(env.WIZA_API_KEY);
    case "lusha": return Boolean(env.LUSHA_API_KEY);
    case "hunter": return Boolean(env.HUNTER_API_KEY);
    case "bettercontact": return Boolean(env.BETTERCONTACT_API_KEY);
    case "fullenrich": return Boolean(env.FULLENRICH_API_KEY);
  }
}

export function enrichmentProviderAvailability(
  env: ContactEnrichmentEnv,
): Record<ContactEnrichmentProvider, boolean> {
  return Object.fromEntries(
    CONTACT_ENRICHMENT_PROVIDERS.map((provider) => [
      provider,
      providerConfigured(env, provider),
    ]),
  ) as Record<ContactEnrichmentProvider, boolean>;
}

async function boundedJson(response: Response): Promise<unknown> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > RESPONSE_LIMIT_BYTES) {
    await response.body?.cancel();
    throw new Error("Provider response exceeded the size limit");
  }
  return response.json<unknown>().catch(() => null);
}

async function providerJson(
  url: string,
  init: RequestInit,
): Promise<{ payload: unknown; status: number }> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await boundedJson(response);
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    throw new ProviderHttpError(
      `Provider request failed with HTTP ${response.status}`,
      response.status,
      retryable,
    );
  }
  return { payload, status: response.status };
}

function resultEvidence(provider: string, status: string): string {
  return JSON.stringify({ provider, status: status.slice(0, 80) });
}

function wizaData(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    throw new Error("Wiza response did not contain data");
  }
  return payload.data;
}

function workEmailFromWiza(data: Record<string, unknown>): string {
  const candidates = [data.email, data.work_email, data.work_email_address];
  for (const candidate of candidates) {
    const email = text(candidate);
    if (validEmail(email)) return email;
  }
  const emails = Array.isArray(data.emails) ? data.emails : [];
  for (const candidate of emails) {
    if (!isRecord(candidate)) continue;
    const type = text(candidate.type).toLowerCase();
    const email = text(candidate.email || candidate.value);
    if ((!type || type.includes("work")) && validEmail(email)) return email;
  }
  return "";
}

function workEmailStatusFromWiza(
  data: Record<string, unknown>,
  email: string,
): string {
  for (const candidate of [
    data.email_status,
    data.work_email_status,
    data.email_verification_status,
  ]) {
    const status = text(candidate);
    if (status) return status;
  }
  const emails = Array.isArray(data.emails) ? data.emails : [];
  for (const candidate of emails) {
    if (!isRecord(candidate)) continue;
    const candidateEmail = text(candidate.email || candidate.value);
    if (candidateEmail.toLowerCase() !== email.toLowerCase()) continue;
    return text(candidate.status || candidate.verification_status);
  }
  return "";
}

async function submitWiza(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  const input = row.input_linkedin_url
    ? { profile_url: row.input_linkedin_url }
    : { full_name: row.input_name, company: row.source_name };
  const { payload } = await providerJson(
    "https://wiza.co/api/individual_reveals",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.WIZA_API_KEY ?? ""}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        individual_reveal: input,
        enrichment_level: "partial",
        email_options: { accept_work: true, accept_personal: false },
      }),
    },
  );
  const data = wizaData(payload);
  const requestId = text(data.id);
  if (!requestId) throw new Error("Wiza response omitted its request ID");
  return { terminal: false, found: false, requestId };
}

async function pollWiza(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  if (!row.request_id) throw new Error("Wiza request ID is missing");
  const { payload } = await providerJson(
    `https://wiza.co/api/individual_reveals/${encodeURIComponent(row.request_id)}`,
    { headers: { Authorization: `Bearer ${env.WIZA_API_KEY ?? ""}` } },
  );
  const data = wizaData(payload);
  const status = text(data.status).toLowerCase();
  if (data.is_complete !== true && !["finished", "complete", "completed"].includes(status)) {
    return { terminal: false, found: false };
  }
  const email = workEmailFromWiza(data);
  const emailStatus = workEmailStatusFromWiza(data, email);
  const credits = isRecord(data.credits) && isRecord(data.credits.api_credits)
    ? numberOrNull(data.credits.api_credits.total)
    : null;
  return {
    terminal: true,
    found: validEmail(email),
    name: text(data.full_name) || text(data.name),
    title: text(data.title),
    email,
    emailStatus: email
      ? providerVerifiedStatus(emailStatus) ? "valid" : "unverified"
      : undefined,
    linkedIn: text(data.linkedin) || text(data.linkedin_profile_url),
    creditsUsed: credits ?? undefined,
    evidence: resultEvidence("wiza", status || "complete"),
  };
}

function lushaContact(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  const results = Array.isArray(payload.results) ? payload.results : [];
  return results.find(isRecord) ?? null;
}

function lushaContactData(
  result: Record<string, unknown>,
): Record<string, unknown> {
  return isRecord(result.data) ? result.data : result;
}

async function runLusha(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  const { firstName, lastName } = splitName(row.input_name);
  const contact = row.input_linkedin_url
    ? { clientReferenceId: String(row.id), linkedinUrl: row.input_linkedin_url }
    : {
        clientReferenceId: String(row.id),
        firstName,
        lastName,
        companyName: row.source_name,
        companyDomain: row.input_company_domain,
      };
  const { payload } = await providerJson(
    "https://api.lusha.com/v3/contacts/search-and-enrich",
    {
      method: "POST",
      headers: {
        api_key: env.LUSHA_API_KEY ?? "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contacts: [contact],
        reveal: ["emails"],
        options: { includePartialProfiles: true },
      }),
    },
  );
  const result = lushaContact(payload);
  const contactData = result ? lushaContactData(result) : null;
  const emails = contactData
    ? Array.isArray(contactData.emails)
      ? contactData.emails
      : Array.isArray(contactData.emailAddresses)
        ? contactData.emailAddresses
        : []
    : [];
  let email = "";
  for (const item of emails) {
    if (!isRecord(item)) continue;
    const candidate = text(item.email || item.emailAddress || item.value);
    const type = text(item.type || item.emailType).toLowerCase();
    if ((!type || type.includes("work")) && validEmail(candidate)) {
      email = candidate;
      break;
    }
  }
  const billing = isRecord(payload) && isRecord(payload.billing)
    ? numberOrNull(payload.billing.creditsCharged)
    : null;
  const name = contactData
    ? text(contactData.fullName) ||
      [text(contactData.firstName), text(contactData.lastName)].filter(Boolean).join(" ")
    : "";
  const jobTitle = contactData?.jobTitle;
  const title = isRecord(jobTitle)
    ? text(jobTitle.title)
    : text(jobTitle) || (contactData ? text(contactData.title) : "");
  return {
    terminal: true,
    found: validEmail(email),
    name,
    title,
    email,
    emailStatus: email ? "unverified" : undefined,
    linkedIn: contactData ? text(contactData.linkedinUrl) : "",
    creditsUsed: billing ?? undefined,
    evidence: resultEvidence("lusha", result ? "complete" : "not_found"),
  };
}

async function runHunter(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  const { firstName, lastName } = splitName(row.input_name);
  const url = new URL("https://api.hunter.io/v2/email-finder");
  url.searchParams.set("domain", row.input_company_domain ?? "");
  url.searchParams.set("first_name", firstName);
  url.searchParams.set("last_name", lastName);
  url.searchParams.set("api_key", env.HUNTER_API_KEY ?? "");
  const { payload } = await providerJson(url.toString(), {});
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  const email = data ? text(data.email) : "";
  const score = data ? numberOrNull(data.score) : null;
  const verification = data && isRecord(data.verification)
    ? text(data.verification.status)
    : data ? text(data.status) : "";
  return {
    terminal: true,
    found: validEmail(email),
    name: row.input_name,
    title: row.input_title ?? "",
    email,
    emailStatus: email
      ? providerVerifiedStatus(verification) ? "valid" : "unverified"
      : undefined,
    creditsUsed: email ? 1 : 0,
    evidence: JSON.stringify({ provider: "hunter", score, verification }),
  };
}

async function submitBetterContact(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  const { firstName, lastName } = splitName(row.input_name);
  const { payload } = await providerJson(
    "https://app.bettercontact.rocks/api/v2/async",
    {
      method: "POST",
      headers: {
        "X-API-Key": env.BETTERCONTACT_API_KEY ?? "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        data: [{
          first_name: firstName,
          last_name: lastName,
          company: row.source_name,
          company_domain: row.input_company_domain,
          ...(row.input_linkedin_url ? { linkedin_url: row.input_linkedin_url } : {}),
          custom_fields: { enrichment_job_id: String(row.id) },
        }],
        enrich_email_address: true,
        enrich_phone_number: false,
      }),
    },
  );
  if (!isRecord(payload)) throw new Error("BetterContact returned malformed data");
  const requestId = text(payload.id);
  if (!requestId) throw new Error("BetterContact omitted its request ID");
  return { terminal: false, found: false, requestId };
}

async function pollBetterContact(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  if (!row.request_id) throw new Error("BetterContact request ID is missing");
  const { payload } = await providerJson(
    `https://app.bettercontact.rocks/api/v2/async/${encodeURIComponent(row.request_id)}`,
    { headers: { "X-API-Key": env.BETTERCONTACT_API_KEY ?? "" } },
  );
  if (!isRecord(payload)) throw new Error("BetterContact returned malformed data");
  if (text(payload.status).toLowerCase() !== "terminated") {
    return { terminal: false, found: false };
  }
  const first = Array.isArray(payload.data) && isRecord(payload.data[0])
    ? payload.data[0]
    : null;
  const email = first ? text(first.contact_email_address) : "";
  const providerStatus = first ? text(first.contact_email_address_status).toLowerCase() : "";
  return {
    terminal: true,
    found: validEmail(email),
    name: first
      ? [text(first.contact_first_name), text(first.contact_last_name)].filter(Boolean).join(" ")
      : "",
    title: first ? text(first.contact_job_title) : "",
    email,
    emailStatus: email
      ? providerVerifiedStatus(providerStatus)
        ? "valid"
        : "unverified"
      : undefined,
    creditsUsed: numberOrNull(payload.credits_consumed) ?? undefined,
    evidence: resultEvidence("bettercontact", providerStatus || "complete"),
  };
}

async function submitFullEnrich(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  const { firstName, lastName } = splitName(row.input_name);
  const { payload } = await providerJson(
    "https://app.fullenrich.com/api/v2/contact/enrich/bulk?silentFail=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.FULLENRICH_API_KEY ?? ""}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: `Job Radar — ${row.source_name}`,
        data: [{
          first_name: firstName,
          last_name: lastName,
          domain: row.input_company_domain,
          company_name: row.source_name,
          ...(row.input_linkedin_url ? { linkedin_url: row.input_linkedin_url } : {}),
          enrich_fields: ["contact.work_emails"],
          custom: { enrichment_job_id: String(row.id) },
        }],
      }),
    },
  );
  if (!isRecord(payload)) throw new Error("FullEnrich returned malformed data");
  const requestId = text(payload.enrichment_id);
  if (!requestId) throw new Error("FullEnrich omitted its request ID");
  return {
    terminal: false,
    found: false,
    requestId,
    pollDelayMs: 5 * 60_000,
  };
}

async function pollFullEnrich(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  if (!row.request_id) throw new Error("FullEnrich request ID is missing");
  const { payload } = await providerJson(
    `https://app.fullenrich.com/api/v1/contact/enrich/bulk/${encodeURIComponent(row.request_id)}`,
    { headers: { Authorization: `Bearer ${env.FULLENRICH_API_KEY ?? ""}` } },
  );
  if (!isRecord(payload)) throw new Error("FullEnrich returned malformed data");
  const status = text(payload.status).toUpperCase();
  if (status !== "FINISHED") {
    if (["CANCELED", "CREDITS_INSUFFICIENT"].includes(status)) {
      throw new ProviderHttpError(`FullEnrich finished with ${status}`, 400, false);
    }
    return { terminal: false, found: false, pollDelayMs: 5 * 60_000 };
  }
  const first = Array.isArray(payload.datas) && isRecord(payload.datas[0])
    ? payload.datas[0]
    : null;
  const contact = first && isRecord(first.contact) ? first.contact : null;
  const profile = contact && isRecord(contact.profile) ? contact.profile : null;
  const position = profile && isRecord(profile.position) ? profile.position : null;
  const emails = contact && Array.isArray(contact.emails)
    ? contact.emails.filter(isRecord)
    : [];
  const firstEmail = emails[0];
  const email = (contact ? text(contact.most_probable_email) : "") ||
    (firstEmail ? text(firstEmail.email) : "");
  const providerStatus = (contact ? text(contact.most_probable_email_status) : "") ||
    (firstEmail ? text(firstEmail.status) : "");
  const cost = isRecord(payload.cost) ? numberOrNull(payload.cost.credits) : null;
  return {
    terminal: true,
    found: validEmail(email),
    name: contact
      ? [text(contact.firstname), text(contact.lastname)].filter(Boolean).join(" ")
      : "",
    title: position ? text(position.title) : "",
    email,
    emailStatus: email
      ? providerVerifiedStatus(providerStatus) ? "valid" : "unverified"
      : undefined,
    linkedIn: profile ? text(profile.linkedin_url) : "",
    creditsUsed: cost ?? undefined,
    evidence: resultEvidence("fullenrich", providerStatus || "complete"),
  };
}

async function executeProvider(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
): Promise<ProviderResult> {
  switch (row.provider) {
    case "hunter": return runHunter(env, row);
    case "lusha": return runLusha(env, row);
    case "wiza": return row.status === "submitted" ? pollWiza(env, row) : submitWiza(env, row);
    case "bettercontact":
      return row.status === "submitted" ? pollBetterContact(env, row) : submitBetterContact(env, row);
    case "fullenrich":
      return row.status === "submitted" ? pollFullEnrich(env, row) : submitFullEnrich(env, row);
  }
}

async function claimDueJob(
  env: ContactEnrichmentEnv,
  now: number,
): Promise<EnrichmentJobRow | null> {
  return env.DB.prepare(
    `UPDATE contact_enrichment_jobs
     SET next_action_at = ?, updated_at = ?
     WHERE id = (
       SELECT id FROM contact_enrichment_jobs
       WHERE status IN ('queued', 'submitted') AND next_action_at <= ?
       ORDER BY CASE status WHEN 'submitted' THEN 0 ELSE 1 END,
                next_action_at ASC, id ASC
       LIMIT 1
     )
     RETURNING id, source_type, source_name, contact_id, provider, status,
       input_name, input_title, input_email, input_linkedin_url,
       input_company_domain, source_revision, request_id,
       provider_contact_id, attempts`,
  )
    .bind(now + CLAIM_TTL_MS, now, now)
    .first<EnrichmentJobRow>();
}

async function recordAttempt(
  env: ContactEnrichmentEnv,
  row: EnrichmentJobRow,
  action: string,
  outcome: string,
  now: number,
  options: { status?: number; credits?: number; error?: string } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO contact_enrichment_attempts (
       job_id, provider, action, outcome, http_status, credits_used,
       error_summary, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      row.id,
      row.provider,
      action,
      outcome,
      options.status ?? null,
      options.credits ?? null,
      options.error?.slice(0, 500) ?? null,
      now,
    )
    .run();
}

async function dailyAttemptCount(
  env: ContactEnrichmentEnv,
  now: number,
): Promise<number> {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  return (
    await env.DB.prepare(
      `SELECT COUNT(*) AS count FROM contact_enrichment_attempts
       WHERE action = 'submit' AND created_at >= ?`,
    )
      .bind(start.getTime())
      .first<number>("count")
  ) ?? 0;
}

export async function processContactEnrichmentJobs(
  env: ContactEnrichmentEnv,
  now = Date.now(),
): Promise<number> {
  const max = positiveInteger(
    env.CONTACT_ENRICHMENT_MAX_PER_INVOCATION,
    DEFAULT_MAX_PER_INVOCATION,
  );
  const dailyLimit = positiveInteger(
    env.CONTACT_ENRICHMENT_DAILY_LIMIT,
    DEFAULT_DAILY_LIMIT,
  );
  let submittedToday = await dailyAttemptCount(env, now);
  let processed = 0;
  for (let index = 0; index < max; index += 1) {
    const row = await claimDueJob(env, now);
    if (!row) break;
    if (!providerConfigured(env, row.provider)) {
      await env.DB.prepare(
        `UPDATE contact_enrichment_jobs
         SET status = 'failed', last_error = ?, completed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(`${row.provider} API key is not configured`, now, now, row.id)
        .run();
      await recordAttempt(env, row, "configure", "failed", now, {
        error: `${row.provider} API key is not configured`,
      });
      processed += 1;
      continue;
    }
    if (row.status === "queued" && submittedToday >= dailyLimit) {
      await env.DB.prepare(
        `UPDATE contact_enrichment_jobs
         SET next_action_at = ?, updated_at = ? WHERE id = ?`,
      )
        .bind(now + 60 * 60_000, now, row.id)
        .run();
      break;
    }
    if (row.status === "submitted" && row.attempts >= MAX_ATTEMPTS) {
      const message = "Provider did not complete before the polling limit";
      await env.DB.prepare(
        `UPDATE contact_enrichment_jobs
         SET status = 'failed', last_error = ?, completed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(message, now, now, row.id)
        .run();
      await recordAttempt(env, row, "poll", "failed", now, { error: message });
      processed += 1;
      continue;
    }
    const action = row.status === "submitted" ? "poll" : "submit";
    if (action === "submit") submittedToday += 1;
    try {
      const result = await executeProvider(env, row);
      if (!result.terminal) {
        await env.DB.prepare(
          `UPDATE contact_enrichment_jobs
           SET status = 'submitted', request_id = COALESCE(?, request_id),
               provider_contact_id = COALESCE(?, provider_contact_id),
               attempts = attempts + 1, next_action_at = ?,
               submitted_at = COALESCE(submitted_at, ?), updated_at = ?,
               last_error = NULL
           WHERE id = ?`,
        )
          .bind(
            result.requestId ?? null,
            result.providerContactId ?? null,
            now + (result.pollDelayMs ?? POLL_DELAY_MS),
            now,
            now,
            row.id,
          )
          .run();
        await recordAttempt(env, row, action, "pending", now, {
          credits: result.creditsUsed,
        });
      } else {
        await env.DB.prepare(
          `UPDATE contact_enrichment_jobs
           SET status = ?, attempts = attempts + 1, next_action_at = ?,
               result_name = ?, result_title = ?, result_email = ?,
               result_email_status = ?, result_linkedin_url = ?,
               provider_evidence = ?, credits_used = ?, last_error = NULL,
               completed_at = ?, updated_at = ?
           WHERE id = ?`,
        )
          .bind(
            result.found ? "complete" : "not_found",
            now,
            result.name || null,
            result.title || null,
            result.email || null,
            result.emailStatus || null,
            result.linkedIn || null,
            result.evidence || null,
            result.creditsUsed ?? null,
            now,
            now,
            row.id,
          )
          .run();
        await recordAttempt(
          env,
          row,
          action,
          result.found ? "complete" : "not_found",
          now,
          { credits: result.creditsUsed },
        );
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const retryable =
        (error instanceof ProviderHttpError && error.retryable) ||
        retryableNetworkError(error);
      const attempts = row.attempts + 1;
      const retry = retryable && attempts < MAX_ATTEMPTS;
      const delay = Math.min(60, 2 ** attempts) * 60_000;
      await env.DB.prepare(
        `UPDATE contact_enrichment_jobs
         SET status = ?, attempts = ?, next_action_at = ?, last_error = ?,
             completed_at = ?, updated_at = ? WHERE id = ?`,
      )
        .bind(
          retry ? row.status : "failed",
          attempts,
          retry ? now + delay : now,
          message,
          retry ? null : now,
          now,
          row.id,
        )
        .run();
      await recordAttempt(env, row, action, retry ? "retry" : "failed", now, {
        status: error instanceof ProviderHttpError ? error.status : undefined,
        error: message,
      });
    }
    processed += 1;
  }
  return processed;
}

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    throw new ContactEnrichmentError("Request body is too large", 413);
  }
  const payload: unknown = await request.json().catch(() => null);
  if (!isRecord(payload)) {
    throw new ContactEnrichmentError("Request body must be an object", 400);
  }
  return payload;
}

function providerValue(value: unknown): ContactEnrichmentProvider {
  if (
    typeof value !== "string" ||
    !CONTACT_ENRICHMENT_PROVIDERS.includes(value as ContactEnrichmentProvider)
  ) {
    throw new ContactEnrichmentError("Select a supported enrichment provider", 400);
  }
  return value as ContactEnrichmentProvider;
}

function contactIdValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new ContactEnrichmentError("Contact ID is invalid", 400);
  }
  return id;
}

export async function enqueueContactEnrichment(
  request: Request,
  env: ContactEnrichmentEnv,
  sourceName: string,
): Promise<Record<string, unknown>> {
  const body = await jsonBody(request);
  const provider = providerValue(body.provider);
  const contactId = contactIdValue(body.contactId);
  if (!providerConfigured(env, provider)) {
    throw new ContactEnrichmentError(
      `${provider} is not configured. Add its API key as a Worker secret first.`,
      409,
    );
  }
  const primary = await env.DB.prepare(
    `SELECT 'company' AS source_type, name AS source_name,
            COALESCE(display_name, name) AS display_name, revision,
            contact_name, contact_title, contact_email,
            contact_linkedin_url, company_domain
     FROM companies WHERE name = ? AND archived_at IS NULL
     UNION ALL
     SELECT 'watchlist', name, COALESCE(display_name, name), revision,
            contact_name, contact_title, contact_email,
            contact_linkedin_url, company_domain
     FROM watchlist_pages WHERE name = ? AND archived_at IS NULL
     LIMIT 1`,
  )
    .bind(sourceName, sourceName)
    .first<Record<string, unknown>>();
  if (!primary) throw new ContactEnrichmentError("Employer not found", 404);

  let contact = primary;
  if (contactId !== null) {
    const secondary = await env.DB.prepare(
      `SELECT id, contact_name, contact_title, contact_email,
              contact_linkedin_url, revision
       FROM secondary_contacts
       WHERE id = ? AND source_type = ? AND source_name = ?
         AND archived_at IS NULL`,
    )
      .bind(contactId, primary.source_type, sourceName)
      .first<Record<string, unknown>>();
    if (!secondary) throw new ContactEnrichmentError("Contact not found", 404);
    contact = {
      ...primary,
      ...secondary,
      company_domain: primary.company_domain,
    };
  }
  const name = text(contact.contact_name);
  const title = text(contact.contact_title);
  const email = text(contact.contact_email);
  const linkedIn = text(contact.contact_linkedin_url);
  const domain = normalizeDomain(text(contact.company_domain));
  if (!name) {
    throw new ContactEnrichmentError("Add the contact's name before enrichment", 400);
  }
  if (["hunter", "lusha", "bettercontact", "fullenrich"].includes(provider) && !domain && !linkedIn) {
    throw new ContactEnrichmentError(
      "Add a company email domain or contact LinkedIn URL before using this provider",
      400,
    );
  }
  if (provider === "hunter" && !domain) {
    throw new ContactEnrichmentError("Hunter requires the company email domain", 400);
  }
  const now = Date.now();
  try {
    const created = await env.DB.prepare(
      `INSERT INTO contact_enrichment_jobs (
         source_type, source_name, contact_id, provider, status,
         input_name, input_title, input_email, input_linkedin_url,
         input_company_domain, source_revision, attempts, next_action_at,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
       RETURNING id`,
    )
      .bind(
        primary.source_type,
        sourceName,
        contactId,
        provider,
        name,
        title || null,
        email || null,
        linkedIn || null,
        domain || null,
        Number(contact.revision) || 1,
        now,
        now,
        now,
      )
      .first<{ id: number }>();
    return { ok: true, id: created?.id ?? null, provider, status: "queued" };
  } catch (error) {
    if (error instanceof Error && /unique/i.test(error.message)) {
      throw new ContactEnrichmentError(
        "This contact already has an active request with that provider",
        409,
      );
    }
    throw error;
  }
}

async function reviewJob(
  env: ContactEnrichmentEnv,
  id: number,
): Promise<EnrichmentJobRow & Record<string, unknown>> {
  const row = await env.DB.prepare(
    `SELECT * FROM contact_enrichment_jobs WHERE id = ?`,
  )
    .bind(id)
    .first<EnrichmentJobRow & Record<string, unknown>>();
  if (!row) throw new ContactEnrichmentError("Enrichment result not found", 404);
  if (row.status !== "complete") {
    throw new ContactEnrichmentError("Only completed results can be reviewed", 409);
  }
  return row;
}

export async function acceptContactEnrichment(
  env: ContactEnrichmentEnv,
  id: number,
  actor: string,
): Promise<Record<string, unknown>> {
  const row = await reviewJob(env, id);
  const email = text(row.result_email);
  const name = text(row.result_name) || row.input_name;
  const title = text(row.result_title) || row.input_title;
  const linkedIn = text(row.result_linkedin_url) || row.input_linkedin_url;
  if (!validEmail(email)) {
    throw new ContactEnrichmentError("Provider result has no valid work email", 409);
  }
  if (text(row.result_name) && !namesReferToSamePerson(row.input_name, text(row.result_name))) {
    throw new ContactEnrichmentError(
      "Provider result does not match the requested contact identity",
      409,
    );
  }
  const now = Date.now();
  const emailStatus = row.result_email_status === "valid" ? "valid" : "unverified";
  const actorLabel = actor.slice(0, 320);
  let reviewGate: D1PreparedStatement;
  let update: D1PreparedStatement;
  if (row.contact_id === null) {
    const table = row.source_type === "company" ? "companies" : "watchlist_pages";
    reviewGate = env.DB.prepare(
      `UPDATE contact_enrichment_jobs
       SET status = 'accepted', reviewed_at = ?, reviewed_by = ?, updated_at = ?
       WHERE id = ? AND status = 'complete'
         AND EXISTS (
           SELECT 1 FROM ${table} WHERE name = ? AND revision = ?
         )
       RETURNING id`,
    ).bind(
      now,
      actorLabel,
      now,
      id,
      row.source_name,
      row.source_revision,
    );
    update = env.DB.prepare(
      `UPDATE ${table}
       SET contact_name = ?, contact_title = ?, contact_email = ?,
           contact_email_status = ?, contact_linkedin_url = ?,
           revision = revision + 1, updated_at = ?, updated_by = ?
       WHERE name = ? AND revision = ?
         AND EXISTS (
           SELECT 1 FROM contact_enrichment_jobs
           WHERE id = ? AND status = 'accepted'
         )
       RETURNING revision`,
    ).bind(
      name,
      title || null,
      email,
      emailStatus,
      linkedIn || null,
      now,
      actorLabel,
      row.source_name,
      row.source_revision,
      id,
    );
  } else {
    reviewGate = env.DB.prepare(
      `UPDATE contact_enrichment_jobs
       SET status = 'accepted', reviewed_at = ?, reviewed_by = ?, updated_at = ?
       WHERE id = ? AND status = 'complete'
         AND EXISTS (
           SELECT 1 FROM secondary_contacts
           WHERE id = ? AND revision = ? AND archived_at IS NULL
         )
       RETURNING id`,
    ).bind(
      now,
      actorLabel,
      now,
      id,
      row.contact_id,
      row.source_revision,
    );
    update = env.DB.prepare(
      `UPDATE secondary_contacts
       SET contact_name = ?, contact_title = ?, contact_email = ?,
           contact_email_status = ?, contact_linkedin_url = ?,
           revision = revision + 1, updated_at = ?, updated_by = ?
       WHERE id = ? AND revision = ? AND archived_at IS NULL
         AND EXISTS (
           SELECT 1 FROM contact_enrichment_jobs
           WHERE id = ? AND status = 'accepted'
         )
       RETURNING revision`,
    ).bind(
      name,
      title || null,
      email,
      emailStatus,
      linkedIn || null,
      now,
      actorLabel,
      row.contact_id,
      row.source_revision,
      id,
    );
  }
  const results = await env.DB.batch([
    reviewGate,
    update,
    env.DB.prepare(
      `INSERT INTO catalog_audit_log (
         actor, action, entity_type, entity_key, before_json, after_json,
         created_at
       )
       SELECT ?, 'accept_enrichment', ?, ?, NULL, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM contact_enrichment_jobs
         WHERE id = ? AND status = 'accepted'
       )`,
    ).bind(
      actorLabel,
      row.source_type,
      row.source_name,
      JSON.stringify({ provider: row.provider, contactId: row.contact_id, emailStatus }),
      now,
      id,
    ),
  ]);
  if (results[0]?.results.length !== 1 || results[1]?.results.length !== 1) {
    throw new ContactEnrichmentError(
      "The contact changed after enrichment started. Reject this result and run it again.",
      409,
    );
  }
  return { ok: true, status: "accepted", emailStatus };
}

export async function rejectContactEnrichment(
  env: ContactEnrichmentEnv,
  id: number,
  actor: string,
): Promise<Record<string, unknown>> {
  await reviewJob(env, id);
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE contact_enrichment_jobs
     SET status = 'rejected', reviewed_at = ?, reviewed_by = ?, updated_at = ?
     WHERE id = ? AND status = 'complete'`,
  )
    .bind(now, actor.slice(0, 320), now, id)
    .run();
  return { ok: true, status: "rejected" };
}
