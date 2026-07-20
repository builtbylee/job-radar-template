import {
  ENRICHMENT_BENCHMARK_CANDIDATES,
  ENRICHMENT_BENCHMARK_QUEUE_VERSION,
  type EnrichmentBenchmarkCandidate,
} from "./enrichment-benchmark-queue";
import { namesReferToSamePerson } from "./outreach";

type BenchmarkProvider = "bettercontact" | "fullenrich";
type BenchmarkStatus =
  | "queued"
  | "submitted"
  | "complete"
  | "not_found"
  | "failed";

export interface EnrichmentBenchmarkEnv {
  readonly DB: D1Database;
  readonly BETTERCONTACT_API_KEY: string;
  readonly FULLENRICH_API_KEY: string;
  readonly ENRICHMENT_BENCHMARK_MAX_PER_INVOCATION: string;
}

interface BenchmarkRow {
  company: string;
  provider: BenchmarkProvider;
  cohort: EnrichmentBenchmarkCandidate["cohort"];
  contact_name: string;
  contact_title: string;
  company_domain: string;
  linkedin_url: string | null;
  baseline_email: string | null;
  status: BenchmarkStatus;
  request_id: string | null;
  attempts: number;
}

interface BenchmarkResult {
  terminal: boolean;
  found: boolean;
  name: string;
  title: string;
  email: string;
  emailStatus: string;
  creditsUsed: number | null;
}

export interface EnrichmentBenchmarkHealth {
  enabled: boolean;
  queued: number;
  submitted: number;
  complete: number;
  notFound: number;
  failed: number;
  identityMatches: number;
  betterContactCredits: number;
  fullEnrichCredits: number;
}

const PROVIDERS: readonly BenchmarkProvider[] = [
  "bettercontact",
  "fullenrich",
];
const CLAIM_TTL_MS = 5 * 60_000;
const POLL_DELAY_MS = 2 * 60_000;
const RETRY_DELAY_MS = 30 * 60_000;
const MAX_ATTEMPTS = 5;
const RESPONSE_LIMIT_BYTES = 512_000;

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

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer value: ${value}`);
  }
  return parsed;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    500,
  );
}

function validEmail(value: string): boolean {
  return (
    value.length <= 254 &&
    !/[\r\n]/.test(value) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  const firstName = parts.shift() ?? "";
  return { firstName, lastName: parts.join(" ") };
}

async function boundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(contentLength) &&
    contentLength > RESPONSE_LIMIT_BYTES
  ) {
    await response.body?.cancel();
    throw new Error("Enrichment response exceeded the size limit");
  }
  return response.json<unknown>();
}

async function getSetting(
  env: EnrichmentBenchmarkEnv,
  key: string,
): Promise<string> {
  return (
    (await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(key)
      .first<string>("value")) ?? ""
  );
}

async function setSetting(
  env: EnrichmentBenchmarkEnv,
  key: string,
  value: string,
  now: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(key, value, now)
    .run();
}

function candidateChangedSql(): string {
  return `enrichment_provider_benchmark.cohort IS NOT excluded.cohort
    OR enrichment_provider_benchmark.contact_name
      IS NOT excluded.contact_name
    OR enrichment_provider_benchmark.contact_title
      IS NOT excluded.contact_title
    OR enrichment_provider_benchmark.company_domain
      IS NOT excluded.company_domain
    OR enrichment_provider_benchmark.linkedin_url
      IS NOT excluded.linkedin_url
    OR enrichment_provider_benchmark.baseline_email
      IS NOT excluded.baseline_email`;
}

export async function synchronizeEnrichmentBenchmark(
  env: EnrichmentBenchmarkEnv,
  now: number,
): Promise<void> {
  if (
    (await getSetting(env, "enrichment_benchmark_queue_version")) ===
    ENRICHMENT_BENCHMARK_QUEUE_VERSION
  ) {
    return;
  }

  await env.DB.prepare(
    "UPDATE enrichment_provider_benchmark SET enabled = 0",
  ).run();
  const changed = candidateChangedSql();
  const statements = ENRICHMENT_BENCHMARK_CANDIDATES.flatMap((candidate) =>
    PROVIDERS.map((provider) =>
      env.DB.prepare(
        `INSERT INTO enrichment_provider_benchmark (
           company, provider, cohort, contact_name, contact_title,
           company_domain, linkedin_url, baseline_email, enabled, status,
           attempts, next_action_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'queued', 0, ?, ?, ?)
         ON CONFLICT(company, provider) DO UPDATE SET
           cohort = excluded.cohort,
           contact_name = excluded.contact_name,
           contact_title = excluded.contact_title,
           company_domain = excluded.company_domain,
           linkedin_url = excluded.linkedin_url,
           baseline_email = excluded.baseline_email,
           enabled = 1,
           status = CASE WHEN ${changed} THEN 'queued' ELSE status END,
           request_id = CASE WHEN ${changed} THEN NULL ELSE request_id END,
           attempts = CASE WHEN ${changed} THEN 0 ELSE attempts END,
           next_action_at = CASE
             WHEN ${changed} THEN excluded.next_action_at ELSE next_action_at
           END,
           result_name = CASE WHEN ${changed} THEN NULL ELSE result_name END,
           result_title = CASE WHEN ${changed} THEN NULL ELSE result_title END,
           result_email = CASE WHEN ${changed} THEN NULL ELSE result_email END,
           result_email_status = CASE
             WHEN ${changed} THEN NULL ELSE result_email_status END,
           identity_match = CASE
             WHEN ${changed} THEN NULL ELSE identity_match END,
           credits_used = CASE
             WHEN ${changed} THEN NULL ELSE credits_used END,
           last_error = CASE WHEN ${changed} THEN NULL ELSE last_error END,
           submitted_at = CASE
             WHEN ${changed} THEN NULL ELSE submitted_at END,
           completed_at = CASE
             WHEN ${changed} THEN NULL ELSE completed_at END,
           updated_at = excluded.updated_at`,
      ).bind(
        candidate.company,
        provider,
        candidate.cohort,
        candidate.contactName,
        candidate.contactTitle,
        candidate.companyDomain,
        candidate.linkedIn ?? null,
        candidate.baselineEmail ?? null,
        now,
        now,
        now,
      ),
    ),
  );
  for (let start = 0; start < statements.length; start += 50) {
    await env.DB.batch(statements.slice(start, start + 50));
  }
  await setSetting(
    env,
    "enrichment_benchmark_queue_version",
    ENRICHMENT_BENCHMARK_QUEUE_VERSION,
    now,
  );
  console.log(
    JSON.stringify({
      event: "enrichment_benchmark_queue_synchronized",
      version: ENRICHMENT_BENCHMARK_QUEUE_VERSION,
      contacts: ENRICHMENT_BENCHMARK_CANDIDATES.length,
      providerRows: statements.length,
    }),
  );
}

async function claimDueRow(
  env: EnrichmentBenchmarkEnv,
  now: number,
): Promise<BenchmarkRow | null> {
  return env.DB.prepare(
    `UPDATE enrichment_provider_benchmark
     SET next_action_at = ?, updated_at = ?
     WHERE (company, provider) = (
       SELECT company, provider
       FROM enrichment_provider_benchmark AS candidate
       WHERE candidate.enabled = 1
         AND candidate.status IN ('queued', 'submitted')
         AND candidate.next_action_at <= ?
       ORDER BY
         CASE candidate.status WHEN 'submitted' THEN 0 ELSE 1 END,
         candidate.next_action_at ASC,
         candidate.company ASC,
         candidate.provider ASC
       LIMIT 1
     )
     RETURNING company, provider, cohort, contact_name, contact_title,
       company_domain, linkedin_url, baseline_email, status, request_id,
       attempts`,
  )
    .bind(now + CLAIM_TTL_MS, now, now)
    .first<BenchmarkRow>();
}

async function submitBetterContact(
  env: EnrichmentBenchmarkEnv,
  row: BenchmarkRow,
): Promise<string> {
  if (!env.BETTERCONTACT_API_KEY) {
    throw new Error("BetterContact API key is not configured");
  }
  const { firstName, lastName } = splitName(row.contact_name);
  const response = await fetch(
    "https://app.bettercontact.rocks/api/v2/async",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": env.BETTERCONTACT_API_KEY,
      },
      body: JSON.stringify({
        data: [
          {
            first_name: firstName,
            last_name: lastName,
            company: row.company,
            company_domain: row.company_domain,
            ...(row.linkedin_url ? { linkedin_url: row.linkedin_url } : {}),
            custom_fields: { company: row.company },
          },
        ],
        enrich_email_address: true,
        enrich_phone_number: false,
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  const payload = await boundedJson(response);
  if (!response.ok || !isRecord(payload)) {
    throw new Error(
      `BetterContact submission failed with HTTP ${response.status}`,
    );
  }
  const requestId = text(payload.id);
  if (!requestId) {
    throw new Error("BetterContact submission omitted the request ID");
  }
  return requestId;
}

async function submitFullEnrich(
  env: EnrichmentBenchmarkEnv,
  row: BenchmarkRow,
): Promise<string> {
  if (!env.FULLENRICH_API_KEY) {
    throw new Error("FullEnrich API key is not configured");
  }
  const { firstName, lastName } = splitName(row.contact_name);
  const response = await fetch(
    "https://app.fullenrich.com/api/v2/contact/enrich/bulk?silentFail=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.FULLENRICH_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: `Job Radar benchmark — ${row.company}`,
        data: [
          {
            first_name: firstName,
            last_name: lastName,
            domain: row.company_domain,
            company_name: row.company,
            ...(row.linkedin_url ? { linkedin_url: row.linkedin_url } : {}),
            enrich_fields: ["contact.work_emails"],
            custom: { company: row.company },
          },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  const payload = await boundedJson(response);
  if (!response.ok || !isRecord(payload)) {
    throw new Error(`FullEnrich submission failed with HTTP ${response.status}`);
  }
  const requestId = text(payload.enrichment_id);
  if (!requestId) {
    throw new Error("FullEnrich submission omitted the enrichment ID");
  }
  return requestId;
}

export function parseBetterContactResult(payload: unknown): BenchmarkResult {
  if (!isRecord(payload)) {
    throw new Error("BetterContact returned malformed results");
  }
  if (text(payload.status).toLowerCase() !== "terminated") {
    return {
      terminal: false,
      found: false,
      name: "",
      title: "",
      email: "",
      emailStatus: "",
      creditsUsed: null,
    };
  }
  const first = Array.isArray(payload.data) && isRecord(payload.data[0])
    ? payload.data[0]
    : null;
  const email = first ? text(first.contact_email_address) : "";
  return {
    terminal: true,
    found: validEmail(email),
    name: first
      ? [text(first.contact_first_name), text(first.contact_last_name)]
          .filter(Boolean)
          .join(" ")
      : "",
    title: first ? text(first.contact_job_title) : "",
    email,
    emailStatus: first ? text(first.contact_email_address_status) : "",
    creditsUsed: numberOrNull(payload.credits_consumed),
  };
}

export function parseFullEnrichResult(payload: unknown): BenchmarkResult {
  if (!isRecord(payload)) {
    throw new Error("FullEnrich returned malformed results");
  }
  const status = text(payload.status).toUpperCase();
  if (["CANCELED", "CREDITS_INSUFFICIENT"].includes(status)) {
    throw new Error(`FullEnrich terminated with status ${status}`);
  }
  if (status !== "FINISHED") {
    return {
      terminal: false,
      found: false,
      name: "",
      title: "",
      email: "",
      emailStatus: "",
      creditsUsed: null,
    };
  }
  const first = Array.isArray(payload.datas) && isRecord(payload.datas[0])
    ? payload.datas[0]
    : null;
  const contact = first && isRecord(first.contact) ? first.contact : null;
  const profile = contact && isRecord(contact.profile)
    ? contact.profile
    : null;
  const position = profile && isRecord(profile.position)
    ? profile.position
    : null;
  const emails = contact && Array.isArray(contact.emails)
    ? contact.emails.filter(isRecord)
    : [];
  const firstEmail = emails[0];
  const email =
    (contact ? text(contact.most_probable_email) : "") ||
    (firstEmail ? text(firstEmail.email) : "");
  const cost = isRecord(payload.cost) ? payload.cost : null;
  return {
    terminal: true,
    found: validEmail(email),
    name: contact
      ? [text(contact.firstname), text(contact.lastname)]
          .filter(Boolean)
          .join(" ")
      : "",
    title: position ? text(position.title) : "",
    email,
    emailStatus:
      (contact ? text(contact.most_probable_email_status) : "") ||
      (firstEmail ? text(firstEmail.status) : ""),
    creditsUsed: cost ? numberOrNull(cost.credits) : null,
  };
}

async function pollBetterContact(
  env: EnrichmentBenchmarkEnv,
  requestId: string,
): Promise<BenchmarkResult> {
  const response = await fetch(
    `https://app.bettercontact.rocks/api/v2/async/${encodeURIComponent(requestId)}`,
    {
      headers: { "X-API-Key": env.BETTERCONTACT_API_KEY },
      signal: AbortSignal.timeout(20_000),
    },
  );
  const payload = await boundedJson(response);
  if (!response.ok) {
    throw new Error(`BetterContact polling failed with HTTP ${response.status}`);
  }
  return parseBetterContactResult(payload);
}

async function pollFullEnrich(
  env: EnrichmentBenchmarkEnv,
  requestId: string,
): Promise<BenchmarkResult> {
  const response = await fetch(
    `https://app.fullenrich.com/api/v1/contact/enrich/bulk/${encodeURIComponent(requestId)}`,
    {
      headers: { Authorization: `Bearer ${env.FULLENRICH_API_KEY}` },
      signal: AbortSignal.timeout(20_000),
    },
  );
  const payload = await boundedJson(response);
  if (!response.ok) {
    throw new Error(`FullEnrich polling failed with HTTP ${response.status}`);
  }
  return parseFullEnrichResult(payload);
}

async function submitRow(
  env: EnrichmentBenchmarkEnv,
  row: BenchmarkRow,
  now: number,
): Promise<void> {
  const requestId = row.provider === "bettercontact"
    ? await submitBetterContact(env, row)
    : await submitFullEnrich(env, row);
  await env.DB.prepare(
    `UPDATE enrichment_provider_benchmark
     SET status = 'submitted', request_id = ?, attempts = attempts + 1,
         next_action_at = ?, submitted_at = ?, updated_at = ?,
         last_error = NULL
     WHERE company = ? AND provider = ?`,
  )
    .bind(
      requestId,
      now + POLL_DELAY_MS,
      now,
      now,
      row.company,
      row.provider,
    )
    .run();
  console.log(
    JSON.stringify({
      event: "enrichment_benchmark_submitted",
      company: row.company,
      provider: row.provider,
    }),
  );
}

async function pollRow(
  env: EnrichmentBenchmarkEnv,
  row: BenchmarkRow,
  now: number,
): Promise<void> {
  if (!row.request_id) {
    throw new Error("Submitted benchmark row has no request ID");
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    throw new Error("Enrichment result exceeded the polling attempt limit");
  }
  const result = row.provider === "bettercontact"
    ? await pollBetterContact(env, row.request_id)
    : await pollFullEnrich(env, row.request_id);
  if (!result.terminal) {
    await env.DB.prepare(
      `UPDATE enrichment_provider_benchmark
       SET attempts = attempts + 1, next_action_at = ?, updated_at = ?
       WHERE company = ? AND provider = ?`,
    )
      .bind(now + POLL_DELAY_MS, now, row.company, row.provider)
      .run();
    return;
  }
  const identityMatch =
    result.name.length > 0 &&
    namesReferToSamePerson(row.contact_name, result.name);
  await env.DB.prepare(
    `UPDATE enrichment_provider_benchmark
     SET status = ?, result_name = ?, result_title = ?, result_email = ?,
         result_email_status = ?, identity_match = ?, credits_used = ?,
         completed_at = ?, next_action_at = ?, updated_at = ?,
         last_error = NULL
     WHERE company = ? AND provider = ?`,
  )
    .bind(
      result.found ? "complete" : "not_found",
      result.name || null,
      result.title || null,
      result.email || null,
      result.emailStatus || null,
      identityMatch ? 1 : 0,
      result.creditsUsed,
      now,
      now,
      now,
      row.company,
      row.provider,
    )
    .run();
  console.log(
    JSON.stringify({
      event: "enrichment_benchmark_completed",
      company: row.company,
      provider: row.provider,
      found: result.found,
      identityMatch,
    }),
  );
}

async function recordFailure(
  env: EnrichmentBenchmarkEnv,
  row: BenchmarkRow,
  now: number,
  error: unknown,
): Promise<void> {
  const attempts = row.attempts + 1;
  const terminal = attempts >= MAX_ATTEMPTS;
  await env.DB.prepare(
    `UPDATE enrichment_provider_benchmark
     SET status = ?, attempts = ?, next_action_at = ?, updated_at = ?,
         last_error = ?
     WHERE company = ? AND provider = ?`,
  )
    .bind(
      terminal ? "failed" : row.status,
      attempts,
      terminal ? now : now + RETRY_DELAY_MS,
      now,
      errorMessage(error),
      row.company,
      row.provider,
    )
    .run();
  console.error(
    JSON.stringify({
      event: "enrichment_benchmark_failed",
      company: row.company,
      provider: row.provider,
      terminal,
      error: errorMessage(error),
    }),
  );
}

export async function processEnrichmentBenchmark(
  env: EnrichmentBenchmarkEnv,
  now: number,
): Promise<number> {
  if ((await getSetting(env, "enrichment_benchmark_enabled")) !== "1") {
    return 0;
  }
  const maximum = positiveInteger(
    env.ENRICHMENT_BENCHMARK_MAX_PER_INVOCATION,
  );
  let processed = 0;
  for (let index = 0; index < maximum; index += 1) {
    const row = await claimDueRow(env, now);
    if (!row) {
      break;
    }
    processed += 1;
    try {
      if (row.status === "queued") {
        await submitRow(env, row, now);
      } else {
        await pollRow(env, row, now);
      }
    } catch (error) {
      await recordFailure(env, row, now, error);
    }
  }

  const remaining = await env.DB.prepare(
    `SELECT COUNT(*) AS count
     FROM enrichment_provider_benchmark
     WHERE enabled = 1 AND status IN ('queued', 'submitted')`,
  ).first<number>("count");
  if ((remaining ?? 0) === 0) {
    await setSetting(env, "enrichment_benchmark_enabled", "0", now);
  }
  return processed;
}

export async function enrichmentBenchmarkHealth(
  env: EnrichmentBenchmarkEnv,
): Promise<EnrichmentBenchmarkHealth> {
  const [enabled, counts] = await Promise.all([
    getSetting(env, "enrichment_benchmark_enabled"),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN enabled = 1 AND status = 'queued'
           THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN enabled = 1 AND status = 'submitted'
           THEN 1 ELSE 0 END) AS submitted,
         SUM(CASE WHEN enabled = 1 AND status = 'complete'
           THEN 1 ELSE 0 END) AS complete,
         SUM(CASE WHEN enabled = 1 AND status = 'not_found'
           THEN 1 ELSE 0 END) AS not_found,
         SUM(CASE WHEN enabled = 1 AND status = 'failed'
           THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN enabled = 1 AND identity_match = 1
           THEN 1 ELSE 0 END) AS identity_matches,
         SUM(CASE WHEN enabled = 1 AND provider = 'bettercontact'
           THEN COALESCE(credits_used, 0) ELSE 0 END)
           AS bettercontact_credits,
         SUM(CASE WHEN enabled = 1 AND provider = 'fullenrich'
           THEN COALESCE(credits_used, 0) ELSE 0 END)
           AS fullenrich_credits
       FROM enrichment_provider_benchmark`,
    ).first<{
      queued: number | null;
      submitted: number | null;
      complete: number | null;
      not_found: number | null;
      failed: number | null;
      identity_matches: number | null;
      bettercontact_credits: number | null;
      fullenrich_credits: number | null;
    }>(),
  ]);
  return {
    enabled: enabled === "1",
    queued: counts?.queued ?? 0,
    submitted: counts?.submitted ?? 0,
    complete: counts?.complete ?? 0,
    notFound: counts?.not_found ?? 0,
    failed: counts?.failed ?? 0,
    identityMatches: counts?.identity_matches ?? 0,
    betterContactCredits: counts?.bettercontact_credits ?? 0,
    fullEnrichCredits: counts?.fullenrich_credits ?? 0,
  };
}
