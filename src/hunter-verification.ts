import {
  HUNTER_VERIFICATION_CANDIDATES,
  HUNTER_VERIFICATION_QUEUE_VERSION,
  type HunterVerificationCandidate,
} from "./hunter-verification-queue";

export interface HunterVerificationEnv {
  readonly DB: D1Database;
  readonly HUNTER_API_KEY: string;
  readonly HUNTER_MAX_PER_INVOCATION: string;
}

type HunterStatus =
  | "queued"
  | "valid"
  | "accept_all"
  | "invalid"
  | "disposable"
  | "unknown"
  | "failed";

interface HunterVerificationRow {
  company: string;
  contact_name: string;
  contact_title: string;
  candidate_email: string;
  status: HunterStatus;
  attempts: number;
  next_action_at: number;
}

interface HunterResult {
  status: Exclude<HunterStatus, "queued" | "failed">;
  score: number | null;
}

export interface HunterVerificationHealth {
  enabled: boolean;
  queued: number;
  valid: number;
  acceptAll: number;
  invalid: number;
  disposable: number;
  unknown: number;
  failed: number;
  creditsCommitted: number;
  creditLimit: number;
}

const BASE_URL = "https://api.hunter.io/v2/email-verifier";
const CREDIT_LIMIT = 50;
const MAX_CHARGED_UNITS = CREDIT_LIMIT * 2;
const CLAIM_DELAY_MS = 15 * 60_000;
const RETRY_DELAY_MS = 60 * 60_000;
const MAX_TEMPORARY_ATTEMPTS = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer value: ${value}`);
  }
  return parsed;
}

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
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

async function getSetting(
  env: HunterVerificationEnv,
  key: string,
): Promise<string> {
  return (
    (await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(key)
      .first<string>("value")) ?? ""
  );
}

async function setSetting(
  env: HunterVerificationEnv,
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
  return `hunter_email_verifications.contact_name IS NOT excluded.contact_name
    OR hunter_email_verifications.contact_title IS NOT excluded.contact_title
    OR hunter_email_verifications.candidate_email
      IS NOT excluded.candidate_email`;
}

export async function synchronizeHunterVerificationQueue(
  env: HunterVerificationEnv,
  now: number,
): Promise<void> {
  if (
    (await getSetting(env, "hunter_verification_queue_version")) ===
    HUNTER_VERIFICATION_QUEUE_VERSION
  ) {
    return;
  }

  await env.DB.prepare(
    "UPDATE hunter_email_verifications SET enabled = 0",
  ).run();
  const changed = candidateChangedSql();
  const statements = HUNTER_VERIFICATION_CANDIDATES.map((candidate) =>
    env.DB.prepare(
      `INSERT INTO hunter_email_verifications (
         company, contact_name, contact_title, candidate_email,
         enabled, status, attempts, next_action_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 1, 'queued', 0, ?, ?, ?)
       ON CONFLICT(company) DO UPDATE SET
         contact_name = excluded.contact_name,
         contact_title = excluded.contact_title,
         candidate_email = excluded.candidate_email,
         enabled = 1,
         status = CASE WHEN ${changed} THEN 'queued' ELSE status END,
         attempts = CASE WHEN ${changed} THEN 0 ELSE attempts END,
         next_action_at = CASE
           WHEN ${changed} THEN excluded.next_action_at ELSE next_action_at END,
         hunter_score = CASE WHEN ${changed} THEN NULL ELSE hunter_score END,
         checked_at = CASE WHEN ${changed} THEN NULL ELSE checked_at END,
         last_error = CASE WHEN ${changed} THEN NULL ELSE last_error END,
         updated_at = excluded.updated_at`,
    ).bind(
      candidate.company,
      candidate.contactName,
      candidate.contactTitle,
      candidate.candidateEmail,
      now,
      now,
      now,
    ),
  );
  for (let start = 0; start < statements.length; start += 50) {
    await env.DB.batch(statements.slice(start, start + 50));
  }
  await setSetting(
    env,
    "hunter_verification_queue_version",
    HUNTER_VERIFICATION_QUEUE_VERSION,
    now,
  );
  console.log(
    JSON.stringify({
      event: "hunter_verification_queue_synchronized",
      version: HUNTER_VERIFICATION_QUEUE_VERSION,
      candidates: HUNTER_VERIFICATION_CANDIDATES.length,
    }),
  );
}

async function claimDueCandidate(
  env: HunterVerificationEnv,
  now: number,
): Promise<HunterVerificationRow | null> {
  return env.DB.prepare(
    `UPDATE hunter_email_verifications
     SET next_action_at = ?, updated_at = ?
     WHERE company = (
       SELECT company FROM hunter_email_verifications
       WHERE enabled = 1 AND status = 'queued' AND next_action_at <= ?
       ORDER BY next_action_at ASC, company ASC
       LIMIT 1
     )
     RETURNING company, contact_name, contact_title, candidate_email,
       status, attempts, next_action_at`,
  )
    .bind(now + CLAIM_DELAY_MS, now, now)
    .first<HunterVerificationRow>();
}

async function reserveCreditUnit(
  env: HunterVerificationEnv,
  now: number,
): Promise<boolean> {
  const reserved = await env.DB.prepare(
    `UPDATE settings
     SET value = CAST(value AS INTEGER) + 1, updated_at = ?
     WHERE key = 'hunter_verification_charged_units'
       AND CAST(value AS INTEGER) < ?
     RETURNING value`,
  )
    .bind(now, MAX_CHARGED_UNITS)
    .first<string>("value");
  return reserved !== null;
}

async function refundCreditUnit(
  env: HunterVerificationEnv,
  now: number,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE settings
     SET value = MAX(CAST(value AS INTEGER) - 1, 0), updated_at = ?
     WHERE key = 'hunter_verification_charged_units'`,
  )
    .bind(now)
    .run();
}

export function parseHunterVerification(payload: unknown): HunterResult {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    throw new Error("Hunter response did not contain verification data");
  }
  const rawStatus = text(payload.data.status)
    .toLowerCase()
    .replace(/-/g, "_");
  const allowed = new Set<HunterResult["status"]>([
    "valid",
    "accept_all",
    "invalid",
    "disposable",
    "unknown",
  ]);
  if (!allowed.has(rawStatus as HunterResult["status"])) {
    throw new Error("Hunter returned an unsupported verification status");
  }
  const score = Number(payload.data.score);
  return {
    status: rawStatus as HunterResult["status"],
    score: Number.isFinite(score) ? score : null,
  };
}

export function hunterStatusConsumesCredit(
  status: HunterResult["status"],
): boolean {
  return ["valid", "accept_all", "invalid"].includes(status);
}

async function hunterRequest(
  env: HunterVerificationEnv,
  email: string,
): Promise<Response> {
  const url = new URL(BASE_URL);
  url.searchParams.set("email", email);
  return fetch(url, {
    headers: { "X-API-KEY": env.HUNTER_API_KEY },
    signal: AbortSignal.timeout(20_000),
  });
}

async function boundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > 256_000) {
    await response.body?.cancel();
    throw new Error("Hunter response exceeded the size limit");
  }
  return response.json<unknown>();
}

async function markTemporaryResult(
  env: HunterVerificationEnv,
  row: HunterVerificationRow,
  now: number,
  message: string,
): Promise<void> {
  const attempts = row.attempts + 1;
  const terminal = attempts >= MAX_TEMPORARY_ATTEMPTS;
  await env.DB.prepare(
    `UPDATE hunter_email_verifications
     SET status = ?, attempts = ?, next_action_at = ?,
         checked_at = ?, updated_at = ?, last_error = ?
     WHERE company = ?`,
  )
    .bind(
      terminal ? "unknown" : "queued",
      attempts,
      terminal ? now : now + RETRY_DELAY_MS,
      now,
      now,
      message,
      row.company,
    )
    .run();
}

async function verifyCandidate(
  env: HunterVerificationEnv,
  row: HunterVerificationRow,
  now: number,
): Promise<void> {
  if (!validEmail(row.candidate_email)) {
    await refundCreditUnit(env, now);
    await env.DB.prepare(
      `UPDATE hunter_email_verifications
       SET status = 'failed', checked_at = ?, updated_at = ?,
           last_error = 'Candidate email failed local validation'
       WHERE company = ?`,
    )
      .bind(now, now, row.company)
      .run();
    return;
  }

  let response: Response;
  try {
    response = await hunterRequest(env, row.candidate_email);
  } catch (error) {
    await refundCreditUnit(env, now);
    await markTemporaryResult(
      env,
      row,
      now,
      `Hunter request did not complete: ${errorMessage(error)}`,
    );
    return;
  }
  if (response.status === 202) {
    await response.body?.cancel();
    await refundCreditUnit(env, now);
    await markTemporaryResult(
      env,
      row,
      now,
      "Hunter deferred verification",
    );
    return;
  }
  const payload = await boundedJson(response);
  if (!response.ok) {
    await refundCreditUnit(env, now);
    if (response.status === 401) {
      await setSetting(env, "hunter_verification_enabled", "0", now);
      throw new Error("Hunter authentication failed");
    }
    if (
      response.status === 403 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      await markTemporaryResult(
        env,
        row,
        now,
        `Hunter temporarily returned HTTP ${response.status}`,
      );
      return;
    }
    throw new Error(`Hunter request failed with HTTP ${response.status}`);
  }

  const result = parseHunterVerification(payload);
  if (!hunterStatusConsumesCredit(result.status)) {
    await refundCreditUnit(env, now);
  }
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE hunter_email_verifications
       SET status = ?, attempts = attempts + 1, hunter_score = ?,
           checked_at = ?, next_action_at = ?, updated_at = ?,
           last_error = NULL
       WHERE company = ?`,
    ).bind(
      result.status,
      result.score,
      now,
      now,
      now,
      row.company,
    ),
  ];
  if (result.status === "valid") {
    statements.push(
      env.DB.prepare(
        `UPDATE companies
         SET contact_name = ?, contact_title = ?, contact_email = ?,
             contact_email_status = 'valid'
         WHERE name = ?
           AND COALESCE(contact_email_status, '') <> 'user_verified'`,
      ).bind(
        row.contact_name,
        row.contact_title,
        row.candidate_email,
        row.company,
      ),
    );
  }
  await env.DB.batch(statements);
  console.log(
    JSON.stringify({
      event: "hunter_email_verification_completed",
      company: row.company,
      status: result.status,
    }),
  );
}

async function recordFailure(
  env: HunterVerificationEnv,
  row: HunterVerificationRow,
  now: number,
  error: unknown,
): Promise<void> {
  const message = errorMessage(error);
  await env.DB.prepare(
    `UPDATE hunter_email_verifications
     SET status = 'failed', attempts = attempts + 1,
         checked_at = ?, next_action_at = ?, updated_at = ?, last_error = ?
     WHERE company = ?`,
  )
    .bind(now, now, now, message, row.company)
    .run();
  console.error(
    JSON.stringify({
      event: "hunter_email_verification_failed",
      company: row.company,
      error: message,
    }),
  );
}

export async function processHunterVerifications(
  env: HunterVerificationEnv,
  now: number,
): Promise<number> {
  if ((await getSetting(env, "hunter_verification_enabled")) !== "1") {
    return 0;
  }
  const maximum = positiveInteger(env.HUNTER_MAX_PER_INVOCATION);
  let processed = 0;
  for (let index = 0; index < maximum; index += 1) {
    const row = await claimDueCandidate(env, now);
    if (!row) {
      break;
    }
    if (!(await reserveCreditUnit(env, now))) {
      await setSetting(env, "hunter_verification_enabled", "0", now);
      break;
    }
    processed += 1;
    try {
      await verifyCandidate(env, row, now);
    } catch (error) {
      await recordFailure(env, row, now, error);
    }
  }

  const remaining = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM hunter_email_verifications
     WHERE enabled = 1 AND status = 'queued'`,
  ).first<number>("count");
  if ((remaining ?? 0) === 0) {
    await setSetting(env, "hunter_verification_enabled", "0", now);
  }
  return processed;
}

export async function hunterVerificationHealth(
  env: HunterVerificationEnv,
): Promise<HunterVerificationHealth> {
  const [enabled, chargedUnits, counts] = await Promise.all([
    getSetting(env, "hunter_verification_enabled"),
    getSetting(env, "hunter_verification_charged_units"),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN enabled = 1 AND status = 'queued'
           THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN enabled = 1 AND status = 'valid'
           THEN 1 ELSE 0 END) AS valid,
         SUM(CASE WHEN enabled = 1 AND status = 'accept_all'
           THEN 1 ELSE 0 END) AS accept_all,
         SUM(CASE WHEN enabled = 1 AND status = 'invalid'
           THEN 1 ELSE 0 END) AS invalid,
         SUM(CASE WHEN enabled = 1 AND status = 'disposable'
           THEN 1 ELSE 0 END) AS disposable,
         SUM(CASE WHEN enabled = 1 AND status = 'unknown'
           THEN 1 ELSE 0 END) AS unknown,
         SUM(CASE WHEN enabled = 1 AND status = 'failed'
           THEN 1 ELSE 0 END) AS failed
       FROM hunter_email_verifications`,
    ).first<{
      queued: number | null;
      valid: number | null;
      accept_all: number | null;
      invalid: number | null;
      disposable: number | null;
      unknown: number | null;
      failed: number | null;
    }>(),
  ]);
  return {
    enabled: enabled === "1",
    queued: counts?.queued ?? 0,
    valid: counts?.valid ?? 0,
    acceptAll: counts?.accept_all ?? 0,
    invalid: counts?.invalid ?? 0,
    disposable: counts?.disposable ?? 0,
    unknown: counts?.unknown ?? 0,
    failed: counts?.failed ?? 0,
    creditsCommitted: integer(chargedUnits) / 2,
    creditLimit: CREDIT_LIMIT,
  };
}
