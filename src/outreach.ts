import type {
  CompanyDefinition,
  ContactEmailStatus,
} from "./companies";
import {
  CONTACT_VERIFICATION_CANDIDATES,
  CONTACT_VERIFICATION_QUEUE_VERSION,
  type ContactVerificationCandidate,
} from "./contact-verification-queue";
import type { Job } from "./fetchers";

export interface OutreachEnv {
  readonly DB: D1Database;
  readonly WIZA_API_KEY: string;
  readonly LUSHA_API_KEY: string;
  readonly GOOGLE_GMAIL_CLIENT_ID: string;
  readonly GOOGLE_GMAIL_CLIENT_SECRET: string;
  readonly GOOGLE_GMAIL_REFRESH_TOKEN: string;
  readonly OUTREACH_ENABLED: string;
  readonly PUBLIC_BASE_URL: string;
  readonly GMAIL_SENDER_EMAIL: string;
  readonly BULK_WIZA_MAX_PER_INVOCATION: string;
}

export type OutreachNotifier = (html: string) => Promise<void>;

export interface PreparedAlertOutreach {
  contactName: string;
  contactTitle: string;
  contactEmail?: string;
  reviewUrl?: string;
}

type OutreachStatus =
  | "research_queued"
  | "reveal_pending"
  | "list_pending"
  | "draft_ready"
  | "awaiting_approval"
  | "sending"
  | "sent"
  | "rejected"
  | "failed"
  | "send_failed";

interface OutreachCaseRow {
  id: number;
  company: string;
  job_id: string;
  job_title: string;
  job_url: string;
  job_location: string | null;
  status: OutreachStatus;
  contact_name: string | null;
  contact_title: string | null;
  contact_email: string | null;
  contact_email_status: ContactEmailStatus | null;
  contact_linkedin: string | null;
  wiza_reveal_id: string | null;
  wiza_list_id: string | null;
  research_attempts: number;
  next_action_at: number;
  draft_subject: string | null;
  draft_text: string | null;
  draft_html: string | null;
  approval_token_hash: string | null;
  approval_expires_at: number | null;
}

interface WizaContact {
  full_name?: unknown;
  name?: unknown;
  title?: unknown;
  location?: unknown;
  linkedin?: unknown;
  linkedin_profile_url?: unknown;
  email?: unknown;
  email_type?: unknown;
  email_status?: unknown;
  emails?: unknown;
}

type ContactVerificationStatus =
  | "queued"
  | "reveal_pending"
  | "verified"
  | "not_found"
  | "failed";

interface ContactVerificationRow {
  company: string;
  contact_name: string;
  contact_title: string;
  candidate_email: string | null;
  candidate_classification: string;
  linkedin_url: string | null;
  status: ContactVerificationStatus;
  wiza_reveal_id: string | null;
  attempts: number;
  next_action_at: number;
}

export interface ContactVerificationHealth {
  enabled: boolean;
  queued: number;
  pending: number;
  verified: number;
  notFound: number;
  failed: number;
}

export interface RankedContact {
  name: string;
  title: string;
  email: string;
  emailStatus: VerifiedContactEmailStatus;
  linkedin?: string;
  location?: string;
  score: number;
}

type VerifiedContactEmailStatus = Exclude<
  ContactEmailStatus,
  "unverified"
>;

export interface OutreachDraft {
  subject: string;
  text: string;
  html: string;
}

const WIZA_BASE_URL = "https://wiza.co/api";
const RETRY_DELAY_MS = 5 * 60_000;
const CREDIT_RETRY_DELAY_MS = 24 * 60 * 60_000;
const POLL_DELAY_MS = 60_000;
const CLAIM_DELAY_MS = 15 * 60_000;
const APPROVAL_LIFETIME_MS = 14 * 24 * 60 * 60_000;
const TERMINAL_RESEARCH_ATTEMPTS = 3;
const BULK_CLAIM_DELAY_MS = 15 * 60_000;

const RESEARCH_TITLES = [
  "Global Head of Talent Acquisition",
  "Global Head of Recruiting",
  "VP Talent Acquisition",
  "Vice President Talent Acquisition",
  "Head of Talent Acquisition",
  "Head of Recruiting",
  "Chief People Officer",
  "Chief Human Resources Officer",
  "CHRO",
  "Global Head of People",
  "Head of People",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function identifierValue(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return stringValue(value);
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

export function isWizaCreditExhaustion(error: unknown): boolean {
  return /no API credits left/i.test(errorMessage(error));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function validEmail(value: string): boolean {
  return (
    value.length <= 254 &&
    !/[\r\n]/.test(value) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

function utf8Base64Url(value: string): string {
  return utf8Base64(value)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function utf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function isApprovedContactTitle(
  title: string,
  company = "",
): boolean {
  const normalized = title.toLowerCase();
  const reviewedException =
    (company === "Arista Networks" &&
      /group vice president, worldwide human resources and operations/.test(
        normalized,
      )) ||
    (company === "Block" && /cfo, coo & people lead/.test(normalized)) ||
    (company === "PostHog" && /global talent partner/.test(normalized)) ||
    (company === "Decagon" && /director of talent/.test(normalized)) ||
    (company === "Mercury" && /director of recruiting/.test(normalized)) ||
    (company === "Nothing" &&
      /director,? global talent acquisition/.test(normalized)) ||
    (company === "Ramp" && /talent acquisition lead/.test(normalized)) ||
    (company === "Lightmatter" &&
      /senior director of talent acquisition/.test(normalized)) ||
    (company === "ClickUp" &&
      /director of global recruiting/.test(normalized)) ||
    (company === "Kioxia" &&
      /managing executive officer, general manager, human resources and administration/.test(
        normalized,
      )) ||
    (company === "Fluidstack" &&
      /director of talent acquisition/.test(normalized)) ||
    (company === "Physical Intelligence" &&
      /(?:talent lead|building @ physical intelligence)/.test(normalized)) ||
    (company === "Thinking Machines Lab" &&
      /(?:lead recruiter|recruiting @ thinking machines lab)/.test(
        normalized,
      )) ||
    (company === "Vultr" &&
      /manager,? talent acquisition/.test(normalized)) ||
    (company === "Gradient Labs" && /talent lead/.test(normalized)) ||
    (company === "Latent Labs" && /strategy & talent/.test(normalized)) ||
    (company === "Omnea" && /talent lead/.test(normalized)) ||
    (company === "Harmonic Security" &&
      /(?:founding recruiter|global talent acquisition leader)/.test(
        normalized,
      )) ||
    (company === "Supabase" &&
      /recruiting \(de facto recruiting lead\)/.test(normalized)) ||
    (company === "QuEra" &&
      /head & senior director of human resources/.test(normalized)) ||
    (company === "Tessl" && /people lead/.test(normalized)) ||
    (company === "Klarna" && /director people and hr/.test(normalized));
  if (reviewedException) {
    return true;
  }
  if (
    /people (operations|ops)/.test(normalized) ||
    (/\b(emea|europe(?:an)?|apac|asia|americas?|latam|international)\b/.test(
      normalized,
    ) &&
      !/\bglobal\b/.test(normalized))
  ) {
    return false;
  }
  const recruitingLeader =
    /(talent acquisition|recruiting|recruitment)/.test(normalized) &&
    /(head|chief|vp|vice president)/.test(normalized);
  const talentLeader =
    /\btalent\b/.test(normalized) &&
    /(head|chief|vp|vice president)/.test(normalized) &&
    !/(people|human resources|\bhr\b|partner)/.test(normalized);
  const peopleFallback =
    /(chief people(?:\s*(?:&|and)\s*[^,]+)? officer|chief human resources officer|\bchro\b|(?:global )?head of (?:people|human resources|hr)|(?:senior )?vice president,?(?: of)? (?:people|human resources|hr)|\b(?:s?vp),?(?: of)? (?:people|human resources|hr))/.test(
      normalized,
    );
  return recruitingLeader || talentLeader || peopleFallback;
}

function titleScore(title: string, company = ""): number {
  const normalized = title.toLowerCase();
  if (!isApprovedContactTitle(title, company)) {
    return 0;
  }
  const recruiting = /(talent acquisition|recruiting|recruitment)/.test(
    normalized,
  );
  const globalBonus = /\bglobal\b/.test(normalized) ? 10 : 0;
  if (recruiting && /\bchief\b/.test(normalized)) {
    return 105 + globalBonus;
  }
  if (recruiting && /\b(vp|vice president)\b/.test(normalized)) {
    return 100 + globalBonus;
  }
  if (recruiting && /\bhead\b/.test(normalized)) {
    return 95 + globalBonus;
  }
  if (/\btalent\b/.test(normalized) && !/\bpeople\b/.test(normalized)) {
    return 85 + globalBonus;
  }
  if (
    /(chief people(?:\s*(?:&|and)\s*[^,]+)? officer|chief human resources officer|\bchro\b)/.test(
      normalized,
    )
  ) {
    return 70;
  }
  return 65;
}

function verifiedWorkEmail(contact: WizaContact): {
  email: string;
  status: "valid";
} | null {
  const emails = Array.isArray(contact.emails)
    ? contact.emails
    : [contact];
  for (const candidate of emails) {
    if (!isRecord(candidate)) {
      continue;
    }
    const email = stringValue(candidate.email);
    const status = stringValue(candidate.email_status).toLowerCase();
    const type = stringValue(candidate.email_type).toLowerCase();
    if (status === "valid" && type === "work" && validEmail(email)) {
      return { email, status: "valid" };
    }
  }
  return null;
}

export function chooseHiringManager(
  contacts: readonly WizaContact[],
  company = "",
): RankedContact | null {
  const ranked: RankedContact[] = [];
  for (const contact of contacts) {
    const email = verifiedWorkEmail(contact);
    const name = stringValue(contact.full_name) || stringValue(contact.name);
    const title = stringValue(contact.title);
    const location = stringValue(contact.location);
    if (!email || !name || !title) {
      continue;
    }
    const leadershipScore = titleScore(title, company);
    if (leadershipScore === 0) {
      continue;
    }
    const regionalBonus =
      /london|united kingdom|\buk\b|dublin|ireland|europe|emea/i.test(location)
        ? 5
        : 0;
    const linkedin =
      stringValue(contact.linkedin) ||
      stringValue(contact.linkedin_profile_url);
    ranked.push({
      name,
      title,
      email: email.email,
      emailStatus: email.status,
      ...(linkedin ? { linkedin } : {}),
      ...(location ? { location } : {}),
      score: leadershipScore + regionalBonus,
    });
  }
  return ranked.sort((left, right) => right.score - left.score)[0] ?? null;
}

export function buildOutreachDraft(input: {
  company: string;
  jobTitle: string;
  contactName: string;
}): OutreachDraft {
  const greeting = firstName(input.contactName);
  const subject = `Interest in ${input.jobTitle} at ${input.company}`;
  const paragraphs = [
    `Hi ${greeting},`,
    `I’ve just seen the ${input.jobTitle} opportunity at ${input.company} and wanted to express my interest directly.`,
    "My background is closely aligned with this role. I would welcome the chance to share the most relevant experience and learn more about the team’s priorities.",
    "Would you be open to a brief conversation?",
    "Thanks,\nYour name",
  ];
  const text = paragraphs.join("\n\n");
  const html = [
    `<p>Hi ${escapeHtml(greeting)},</p>`,
    `<p>I’ve just seen the ${escapeHtml(input.jobTitle)} opportunity at ${escapeHtml(input.company)} and wanted to express my interest directly.</p>`,
    "<p>My background is closely aligned with this role. I would welcome the chance to share the most relevant experience and learn more about the team’s priorities.</p>",
    "<p>Would you be open to a brief conversation?</p>",
    "<p>Thanks,<br>Your name</p>",
  ].join("");
  return { subject, text, html };
}

async function wizaRequest(
  env: OutreachEnv,
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  if (!env.WIZA_API_KEY) {
    throw new Error("Wiza API key is not configured");
  }
  const response = await fetch(`${WIZA_BASE_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.WIZA_API_KEY}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
    signal: AbortSignal.timeout(15_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const status =
    isRecord(payload) && isRecord(payload.status) ? payload.status : null;
  const statusMessage = status
    ? stringValue(status.message).replace(/[\r\n]+/g, " ").slice(0, 200)
    : "";
  if (!response.ok || !isRecord(payload)) {
    throw new Error(
      `Wiza request failed with HTTP ${response.status}${statusMessage ? `: ${statusMessage}` : ""}`,
    );
  }
  const statusCode = status ? Number(status.code) : response.status;
  if (statusCode >= 400) {
    throw new Error(
      `Wiza returned status ${statusCode}${statusMessage ? `: ${statusMessage}` : ""}`,
    );
  }
  return payload;
}

function responseData(payload: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(payload.data)) {
    throw new Error("Wiza response did not contain data");
  }
  return payload.data;
}

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer value: ${value}`);
  }
  return parsed;
}

function normalizedNameParts(value: string): string[] {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
}

export function namesReferToSamePerson(
  expected: string,
  returned: string,
): boolean {
  const expectedParts = normalizedNameParts(expected);
  const returnedParts = normalizedNameParts(returned);
  if (expectedParts.length === 0 || returnedParts.length === 0) {
    return false;
  }
  if (expectedParts.join("") === returnedParts.join("")) {
    return true;
  }
  if (expectedParts.length < 2 || returnedParts.length < 2) {
    return false;
  }
  return (
    expectedParts.at(-1) === returnedParts.at(-1) &&
    expectedParts[0]?.[0] === returnedParts[0]?.[0]
  );
}

export function contactVerificationInput(
  candidate: Pick<
    ContactVerificationCandidate,
    "company" | "contactName" | "linkedIn"
  >,
): Record<string, string> {
  if (candidate.linkedIn) {
    return { profile_url: candidate.linkedIn };
  }
  return {
    full_name: candidate.contactName,
    company: candidate.company,
  };
}

function verifiedExpectedContact(
  data: Record<string, unknown>,
  company: string,
  expectedName: string,
): RankedContact | null {
  const email = verifiedWorkEmail(data);
  const name = stringValue(data.full_name) || stringValue(data.name);
  const title = stringValue(data.title);
  if (
    !email ||
    !name ||
    !title ||
    !namesReferToSamePerson(expectedName, name) ||
    !isApprovedContactTitle(title, company)
  ) {
    return null;
  }
  const linkedin =
    stringValue(data.linkedin) || stringValue(data.linkedin_profile_url);
  const location = stringValue(data.location);
  return {
    name,
    title,
    email: email.email,
    emailStatus: email.status,
    ...(linkedin ? { linkedin } : {}),
    ...(location ? { location } : {}),
    score: titleScore(title, company),
  };
}

function revealCredits(data: Record<string, unknown>): number | null {
  const credits = isRecord(data.credits) ? data.credits : null;
  const apiCredits =
    credits && isRecord(credits.api_credits) ? credits.api_credits : null;
  const total = apiCredits ? Number(apiCredits.total) : Number.NaN;
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

function queueCandidateChangedSql(): string {
  return `contact_verifications.contact_name IS NOT excluded.contact_name
    OR contact_verifications.contact_title IS NOT excluded.contact_title
    OR contact_verifications.candidate_email IS NOT excluded.candidate_email
    OR contact_verifications.candidate_classification
      IS NOT excluded.candidate_classification
    OR contact_verifications.linkedin_url IS NOT excluded.linkedin_url`;
}

export async function synchronizeContactVerificationQueue(
  env: OutreachEnv,
  now: number,
): Promise<void> {
  const version = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("contact_verification_queue_version")
    .first<string>("value");
  if (version === CONTACT_VERIFICATION_QUEUE_VERSION) {
    return;
  }

  await env.DB.prepare("UPDATE contact_verifications SET enabled = 0").run();
  const changed = queueCandidateChangedSql();
  const statements = CONTACT_VERIFICATION_CANDIDATES.map((candidate) =>
    env.DB.prepare(
      `INSERT INTO contact_verifications (
         company, contact_name, contact_title, candidate_email,
         candidate_classification, linkedin_url, enabled, status,
         next_action_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, 'queued', ?, ?, ?)
       ON CONFLICT(company) DO UPDATE SET
         contact_name = excluded.contact_name,
         contact_title = excluded.contact_title,
         candidate_email = excluded.candidate_email,
         candidate_classification = excluded.candidate_classification,
         linkedin_url = excluded.linkedin_url,
         enabled = 1,
         status = CASE WHEN ${changed} THEN 'queued' ELSE status END,
         wiza_reveal_id = CASE
           WHEN ${changed} THEN NULL ELSE wiza_reveal_id END,
         attempts = CASE WHEN ${changed} THEN 0 ELSE attempts END,
         next_action_at = CASE
           WHEN ${changed} THEN excluded.next_action_at ELSE next_action_at END,
         verified_name = CASE
           WHEN ${changed} THEN NULL ELSE verified_name END,
         verified_title = CASE
           WHEN ${changed} THEN NULL ELSE verified_title END,
         verified_email = CASE
           WHEN ${changed} THEN NULL ELSE verified_email END,
         verified_linkedin = CASE
           WHEN ${changed} THEN NULL ELSE verified_linkedin END,
         verified_at = CASE WHEN ${changed} THEN NULL ELSE verified_at END,
         credits_used = CASE WHEN ${changed} THEN NULL ELSE credits_used END,
         last_error = CASE WHEN ${changed} THEN NULL ELSE last_error END,
         updated_at = excluded.updated_at`,
    ).bind(
      candidate.company,
      candidate.contactName,
      candidate.contactTitle,
      candidate.candidateEmail ?? null,
      candidate.evidenceClassification,
      candidate.linkedIn ?? null,
      now,
      now,
      now,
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
    .bind(
      "contact_verification_queue_version",
      CONTACT_VERIFICATION_QUEUE_VERSION,
      now,
    )
    .run();
  console.log(JSON.stringify({
    event: "contact_verification_queue_synchronized",
    version: CONTACT_VERIFICATION_QUEUE_VERSION,
    candidates: CONTACT_VERIFICATION_CANDIDATES.length,
  }));
}

async function bulkVerificationEnabled(env: OutreachEnv): Promise<boolean> {
  return (
    await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind("bulk_wiza_enabled")
      .first<string>("value")
  ) === "1";
}

async function setBulkVerificationEnabled(
  env: OutreachEnv,
  enabled: boolean,
  now: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  )
    .bind("bulk_wiza_enabled", enabled ? "1" : "0", now)
    .run();
}

async function claimDueContactVerification(
  env: OutreachEnv,
  now: number,
): Promise<ContactVerificationRow | null> {
  return env.DB.prepare(
    `UPDATE contact_verifications
     SET next_action_at = ?, updated_at = ?
     WHERE company = (
       SELECT company FROM contact_verifications
       WHERE enabled = 1
         AND status IN ('queued', 'reveal_pending')
         AND next_action_at <= ?
       ORDER BY
         CASE status WHEN 'reveal_pending' THEN 0 ELSE 1 END,
         next_action_at ASC,
         company ASC
       LIMIT 1
     )
     RETURNING company, contact_name, contact_title, candidate_email,
       candidate_classification, linkedin_url, status, wiza_reveal_id,
       attempts, next_action_at`,
  )
    .bind(now + BULK_CLAIM_DELAY_MS, now, now)
    .first<ContactVerificationRow>();
}

async function startContactVerification(
  env: OutreachEnv,
  row: ContactVerificationRow,
  now: number,
): Promise<void> {
  const input = contactVerificationInput({
    company: row.company,
    contactName: row.contact_name,
    ...(row.linkedin_url ? { linkedIn: row.linkedin_url } : {}),
  });
  const payload = await wizaRequest(env, "/individual_reveals", {
    method: "POST",
    body: JSON.stringify({
      individual_reveal: input,
      enrichment_level: "partial",
      email_options: {
        accept_work: true,
        accept_personal: false,
      },
    }),
  });
  const revealId = identifierValue(responseData(payload).id);
  if (!revealId) {
    throw new Error("Wiza reveal did not return an id");
  }
  await env.DB.prepare(
    `UPDATE contact_verifications
     SET status = 'reveal_pending', wiza_reveal_id = ?,
         next_action_at = ?, updated_at = ?, last_error = NULL
     WHERE company = ?`,
  )
    .bind(revealId, now + POLL_DELAY_MS, now, row.company)
    .run();
}

async function pollContactVerification(
  env: OutreachEnv,
  row: ContactVerificationRow,
  now: number,
): Promise<void> {
  if (!row.wiza_reveal_id) {
    throw new Error("Wiza reveal id is missing");
  }
  const payload = await wizaRequest(
    env,
    `/individual_reveals/${encodeURIComponent(row.wiza_reveal_id)}`,
  );
  const data = responseData(payload);
  const status = stringValue(data.status).toLowerCase();
  if (
    data.is_complete !== true &&
    !["finished", "complete", "completed"].includes(status)
  ) {
    await env.DB.prepare(
      `UPDATE contact_verifications
       SET next_action_at = ?, updated_at = ?
       WHERE company = ?`,
    )
      .bind(now + POLL_DELAY_MS, now, row.company)
      .run();
    return;
  }

  const contact = verifiedExpectedContact(
    data,
    row.company,
    row.contact_name,
  );
  const credits = revealCredits(data);
  if (!contact) {
    await env.DB.prepare(
      `UPDATE contact_verifications
       SET status = 'not_found', next_action_at = ?, updated_at = ?,
           credits_used = ?, last_error = ?
       WHERE company = ?`,
    )
      .bind(
        now,
        now,
        credits,
        "Wiza did not return a valid work email for the expected contact",
        row.company,
      )
      .run();
    return;
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE contact_verifications
       SET status = 'verified', verified_name = ?, verified_title = ?,
           verified_email = ?, verified_linkedin = ?, verified_at = ?,
           credits_used = ?, next_action_at = ?, updated_at = ?,
           last_error = NULL
       WHERE company = ?`,
    ).bind(
      contact.name,
      contact.title,
      contact.email,
      contact.linkedin ?? null,
      now,
      credits,
      now,
      now,
      row.company,
    ),
    env.DB.prepare(
      `UPDATE companies
       SET contact_name = ?, contact_title = ?, contact_email = ?,
           contact_email_status = 'valid'
       WHERE name = ?
         AND COALESCE(contact_email_status, '') <> 'user_verified'`,
    ).bind(
      contact.name,
      contact.title,
      contact.email,
      row.company,
    ),
  ]);
  console.log(JSON.stringify({
    event: "contact_email_verified",
    company: row.company,
    creditsUsed: credits,
  }));
}

async function recordContactVerificationFailure(
  env: OutreachEnv,
  row: ContactVerificationRow,
  now: number,
  error: unknown,
): Promise<void> {
  const attempts = row.attempts + 1;
  const message = errorMessage(error);
  if (isWizaCreditExhaustion(error)) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE contact_verifications
         SET attempts = ?, next_action_at = ?, updated_at = ?, last_error = ?
         WHERE company = ?`,
      ).bind(
        attempts,
        now + CREDIT_RETRY_DELAY_MS,
        now,
        message,
        row.company,
      ),
      env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES ('bulk_wiza_enabled', '0', ?)
         ON CONFLICT(key) DO UPDATE SET value = '0', updated_at = excluded.updated_at`,
      ).bind(now),
    ]);
    console.error(JSON.stringify({
      event: "bulk_contact_verification_paused",
      reason: "credits_exhausted",
      company: row.company,
    }));
    return;
  }

  const terminal = attempts >= TERMINAL_RESEARCH_ATTEMPTS;
  await env.DB.prepare(
    `UPDATE contact_verifications
     SET status = ?, attempts = ?, next_action_at = ?,
         updated_at = ?, last_error = ?
     WHERE company = ?`,
  )
    .bind(
      terminal ? "failed" : row.status,
      attempts,
      terminal ? now : now + RETRY_DELAY_MS,
      now,
      message,
      row.company,
    )
    .run();
  console.error(JSON.stringify({
    event: "contact_verification_failed",
    company: row.company,
    terminal,
    error: message,
  }));
}

export async function processBulkContactVerifications(
  env: OutreachEnv,
  now: number,
): Promise<number> {
  if (!(await bulkVerificationEnabled(env))) {
    return 0;
  }
  const maximum = positiveInteger(env.BULK_WIZA_MAX_PER_INVOCATION);
  let processed = 0;
  for (let index = 0; index < maximum; index += 1) {
    const row = await claimDueContactVerification(env, now);
    if (!row) {
      break;
    }
    processed += 1;
    try {
      if (row.status === "queued") {
        await startContactVerification(env, row, now);
      } else {
        await pollContactVerification(env, row, now);
      }
    } catch (error) {
      await recordContactVerificationFailure(env, row, now, error);
      if (isWizaCreditExhaustion(error)) {
        break;
      }
    }
  }

  if (processed === 0) {
    const remaining = await env.DB.prepare(
      `SELECT COUNT(*) AS count FROM contact_verifications
       WHERE enabled = 1 AND status IN ('queued', 'reveal_pending')`,
    ).first<number>("count");
    if ((remaining ?? 0) === 0) {
      await setBulkVerificationEnabled(env, false, now);
      console.log(JSON.stringify({
        event: "bulk_contact_verification_completed",
      }));
    }
  }
  return processed;
}

export async function contactVerificationHealth(
  env: OutreachEnv,
): Promise<ContactVerificationHealth> {
  const [enabled, counts] = await Promise.all([
    bulkVerificationEnabled(env),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN enabled = 1 AND status = 'queued'
           THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN enabled = 1 AND status = 'reveal_pending'
           THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN enabled = 1 AND status = 'verified'
           THEN 1 ELSE 0 END) AS verified,
         SUM(CASE WHEN enabled = 1 AND status = 'not_found'
           THEN 1 ELSE 0 END) AS not_found,
         SUM(CASE WHEN enabled = 1 AND status = 'failed'
           THEN 1 ELSE 0 END) AS failed
       FROM contact_verifications`,
    ).first<{
      queued: number | null;
      pending: number | null;
      verified: number | null;
      not_found: number | null;
      failed: number | null;
    }>(),
  ]);
  return {
    enabled,
    queued: counts?.queued ?? 0,
    pending: counts?.pending ?? 0,
    verified: counts?.verified ?? 0,
    notFound: counts?.not_found ?? 0,
    failed: counts?.failed ?? 0,
  };
}

async function updateCase(
  env: OutreachEnv,
  id: number,
  status: OutreachStatus,
  now: number,
  nextActionAt: number,
  fields: {
    contact?: RankedContact;
    revealId?: string;
    listId?: string;
    error?: string | null;
  } = {},
): Promise<void> {
  await env.DB.prepare(
    `UPDATE outreach_cases
     SET status = ?, next_action_at = ?, updated_at = ?,
         contact_name = COALESCE(?, contact_name),
         contact_title = COALESCE(?, contact_title),
         contact_email = COALESCE(?, contact_email),
         contact_email_status = COALESCE(?, contact_email_status),
         contact_linkedin = COALESCE(?, contact_linkedin),
         wiza_reveal_id = COALESCE(?, wiza_reveal_id),
         wiza_list_id = COALESCE(?, wiza_list_id),
         last_error = ?
     WHERE id = ?`,
  )
    .bind(
      status,
      nextActionAt,
      now,
      fields.contact?.name ?? null,
      fields.contact?.title ?? null,
      fields.contact?.email ?? null,
      fields.contact?.emailStatus ?? null,
      fields.contact?.linkedin ?? null,
      fields.revealId ?? null,
      fields.listId ?? null,
      fields.error ?? null,
      id,
    )
    .run();
}

function knownContactIsUsable(row: OutreachCaseRow): boolean {
  return Boolean(
    row.contact_name &&
      row.contact_title &&
      !/[\/;]/.test(row.contact_name) &&
      isApprovedContactTitle(row.contact_title, row.company),
  );
}

export function isVerifiedContactEmailStatus(
  status: ContactEmailStatus | null | undefined,
): status is VerifiedContactEmailStatus {
  return status === "valid" || status === "user_verified";
}

async function startKnownContactReveal(
  env: OutreachEnv,
  row: OutreachCaseRow,
  now: number,
): Promise<void> {
  const individualReveal =
    row.contact_email && validEmail(row.contact_email)
      ? { email: row.contact_email }
      : {
          full_name: row.contact_name,
          company: row.company,
        };
  const payload = await wizaRequest(env, "/individual_reveals", {
    method: "POST",
    body: JSON.stringify({
      individual_reveal: individualReveal,
      enrichment_level: "partial",
      email_options: {
        accept_work: true,
        accept_personal: false,
      },
    }),
  });
  const id = identifierValue(responseData(payload).id);
  if (!id) {
    throw new Error("Wiza reveal did not return an id");
  }
  await updateCase(env, row.id, "reveal_pending", now, now + POLL_DELAY_MS, {
    revealId: id,
  });
}

async function startProspectList(
  env: OutreachEnv,
  row: OutreachCaseRow,
  now: number,
): Promise<void> {
  const payload = await wizaRequest(env, "/prospects/create_prospect_list", {
    method: "POST",
    body: JSON.stringify({
      filters: {
        job_company: [{ v: row.company, s: "i" }],
        job_title: RESEARCH_TITLES.map((title) => ({ v: title, s: "i" })),
      },
      list: {
        name: `Job Radar: ${row.company} ${row.job_id}`.slice(0, 100),
        max_profiles: 5,
        enrichment_level: "partial",
        email_options: {
          accept_work: true,
          accept_personal: false,
          accept_generic: false,
        },
      },
    }),
  });
  const id = identifierValue(responseData(payload).id);
  if (!id) {
    throw new Error("Wiza prospect search did not return a list id");
  }
  await updateCase(env, row.id, "list_pending", now, now + POLL_DELAY_MS, {
    listId: id,
  });
}

function revealContact(
  data: Record<string, unknown>,
  company: string,
): RankedContact | null {
  return chooseHiringManager([data as WizaContact], company);
}

async function createDraft(
  env: OutreachEnv,
  row: OutreachCaseRow,
  contact: RankedContact,
  now: number,
): Promise<void> {
  const draft = buildOutreachDraft({
    company: row.company,
    jobTitle: row.job_title,
    contactName: contact.name,
  });
  await env.DB.prepare(
    `UPDATE outreach_cases
     SET status = 'draft_ready', contact_name = ?, contact_title = ?,
         contact_email = ?, contact_email_status = ?,
         contact_linkedin = ?, draft_subject = ?, draft_text = ?,
         draft_html = ?, approval_token_hash = NULL,
         approval_expires_at = NULL, next_action_at = ?, updated_at = ?,
         last_error = NULL
     WHERE id = ?`,
  )
    .bind(
      contact.name,
      contact.title,
      contact.email,
      contact.emailStatus,
      contact.linkedin ?? null,
      draft.subject,
      draft.text,
      draft.html,
      now,
      now,
      row.id,
    )
    .run();
  await env.DB.prepare(
    `UPDATE companies
     SET contact_name = ?, contact_title = ?, contact_email = ?,
         contact_email_status = ?
     WHERE name = ?`,
  )
    .bind(
      contact.name,
      contact.title,
      contact.email,
      contact.emailStatus,
      row.company,
    )
    .run();
}

export async function prepareAlertOutreach(
  env: OutreachEnv,
  company: CompanyDefinition,
  job: Job,
  now: number,
): Promise<PreparedAlertOutreach | null> {
  if (!company.contactName || !company.contactTitle) {
    return null;
  }
  const contact: PreparedAlertOutreach = {
    contactName: company.contactName,
    contactTitle: company.contactTitle,
  };
  if (
    !company.contactEmail ||
    !validEmail(company.contactEmail) ||
    !isVerifiedContactEmailStatus(company.contactEmailStatus)
  ) {
    return contact;
  }
  contact.contactEmail = company.contactEmail;
  if (env.OUTREACH_ENABLED !== "true" || !env.PUBLIC_BASE_URL) {
    return contact;
  }

  const token = randomToken();
  const tokenHash = await sha256(token);
  const expiresAt = now + APPROVAL_LIFETIME_MS;
  const draft = buildOutreachDraft({
    company: company.displayName ?? company.name,
    jobTitle: job.title,
    contactName: company.contactName,
  });
  const prepared = await env.DB.prepare(
    `INSERT INTO outreach_cases (
       company, job_id, job_title, job_url, job_location, status,
       contact_name, contact_title, contact_email, contact_email_status,
       next_action_at, draft_subject, draft_text, draft_html,
       approval_token_hash, approval_expires_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?)
     ON CONFLICT(company, job_id) DO UPDATE SET
       job_title = excluded.job_title,
       job_url = excluded.job_url,
       job_location = excluded.job_location,
       status = 'awaiting_approval',
       contact_name = excluded.contact_name,
       contact_title = excluded.contact_title,
       contact_email = excluded.contact_email,
       contact_email_status = excluded.contact_email_status,
       next_action_at = excluded.next_action_at,
       draft_subject = excluded.draft_subject,
       draft_text = excluded.draft_text,
       draft_html = excluded.draft_html,
       approval_token_hash = excluded.approval_token_hash,
       approval_expires_at = excluded.approval_expires_at,
       last_error = NULL,
       updated_at = excluded.updated_at
     WHERE outreach_cases.status NOT IN ('sending', 'sent', 'rejected')
     RETURNING id`,
  )
    .bind(
      company.name,
      job.id,
      job.title,
      job.url,
      job.location ?? null,
      company.contactName,
      company.contactTitle,
      company.contactEmail,
      company.contactEmailStatus,
      expiresAt,
      draft.subject,
      draft.text,
      draft.html,
      tokenHash,
      expiresAt,
      now,
      now,
    )
    .first<{ id: number }>();
  if (!prepared) {
    return contact;
  }
  const reviewUrl = new URL("/outreach/review", env.PUBLIC_BASE_URL);
  reviewUrl.searchParams.set("token", token);
  contact.reviewUrl = reviewUrl.toString();
  return contact;
}

async function pollReveal(
  env: OutreachEnv,
  row: OutreachCaseRow,
  now: number,
): Promise<void> {
  if (!row.wiza_reveal_id) {
    throw new Error("Wiza reveal id is missing");
  }
  const payload = await wizaRequest(
    env,
    `/individual_reveals/${encodeURIComponent(row.wiza_reveal_id)}`,
  );
  const data = responseData(payload);
  if (data.is_complete !== true && stringValue(data.status) !== "finished") {
    await updateCase(
      env,
      row.id,
      "reveal_pending",
      now,
      now + POLL_DELAY_MS,
    );
    return;
  }
  const contact = revealContact(data, row.company);
  if (contact) {
    await createDraft(env, row, contact, now);
    return;
  }
  await startProspectList(env, row, now);
}

async function pollList(
  env: OutreachEnv,
  row: OutreachCaseRow,
  now: number,
): Promise<void> {
  if (!row.wiza_list_id) {
    throw new Error("Wiza list id is missing");
  }
  const listPayload = await wizaRequest(
    env,
    `/lists/${encodeURIComponent(row.wiza_list_id)}`,
  );
  const listData = responseData(listPayload);
  const status = stringValue(listData.status).toLowerCase();
  const finishedAt = stringValue(listData.finished_at);
  if (
    !finishedAt &&
    !["finished", "complete", "completed"].includes(status)
  ) {
    await updateCase(env, row.id, "list_pending", now, now + POLL_DELAY_MS);
    return;
  }
  const contactsPayload = await wizaRequest(
    env,
    `/lists/${encodeURIComponent(row.wiza_list_id)}/contacts?segment=people`,
  );
  const rawContacts = contactsPayload.data;
  const contacts = Array.isArray(rawContacts)
    ? rawContacts.filter(isRecord) as WizaContact[]
    : [];
  const contact = chooseHiringManager(contacts, row.company);
  if (contact) {
    await createDraft(env, row, contact, now);
    return;
  }
  await updateCase(env, row.id, "failed", now, now, {
    error: "No verified recruiting leadership email was found",
  });
}

async function notifyDraft(
  env: OutreachEnv,
  row: OutreachCaseRow,
  notify: OutreachNotifier,
  now: number,
): Promise<void> {
  const token = randomToken();
  const tokenHash = await sha256(token);
  const expiresAt = now + APPROVAL_LIFETIME_MS;
  const claimed = await env.DB.prepare(
    `UPDATE outreach_cases
     SET status = 'awaiting_approval', approval_token_hash = ?,
         approval_expires_at = ?, next_action_at = ?, updated_at = ?,
         last_error = NULL
     WHERE id = ? AND status = 'draft_ready'
     RETURNING id`,
  )
    .bind(tokenHash, expiresAt, expiresAt, now, row.id)
    .first<{ id: number }>();
  if (!claimed) {
    return;
  }
  const reviewUrl = new URL("/outreach/review", env.PUBLIC_BASE_URL);
  reviewUrl.searchParams.set("token", token);
  try {
    await notify(
      [
        "✉️ <b>Outreach draft ready for review</b>",
        `${escapeHtml(row.company)} — ${escapeHtml(row.job_title)}`,
        `To: <b>${escapeHtml(row.contact_name ?? "")}</b> — ${escapeHtml(row.contact_title ?? "")}`,
        `Verified work email: ${escapeHtml(row.contact_email ?? "")}`,
        "",
        `<a href="${escapeHtml(reviewUrl.toString())}">Review, approve or reject draft</a>`,
      ].join("\n"),
    );
  } catch (error) {
    await env.DB.prepare(
      `UPDATE outreach_cases
       SET status = 'draft_ready', approval_token_hash = NULL,
           approval_expires_at = NULL, next_action_at = ?, updated_at = ?,
           last_error = ?
       WHERE id = ? AND status = 'awaiting_approval'`,
    )
      .bind(now + RETRY_DELAY_MS, now, errorMessage(error), row.id)
      .run();
    throw error;
  }
}

async function claimDueCase(
  env: OutreachEnv,
  now: number,
): Promise<OutreachCaseRow | null> {
  return env.DB.prepare(
    `UPDATE outreach_cases
     SET next_action_at = ?, updated_at = ?
     WHERE id = (
       SELECT id FROM outreach_cases
       WHERE status IN (
         'research_queued', 'reveal_pending', 'list_pending', 'draft_ready'
       )
         AND next_action_at <= ?
       ORDER BY next_action_at ASC, id ASC
       LIMIT 1
     )
     RETURNING *`,
  )
    .bind(now + CLAIM_DELAY_MS, now, now)
    .first<OutreachCaseRow>();
}

async function recordResearchFailure(
  env: OutreachEnv,
  row: OutreachCaseRow,
  now: number,
  error: unknown,
): Promise<void> {
  const attempts = row.research_attempts + 1;
  const message = errorMessage(error);
  if (isWizaCreditExhaustion(error)) {
    await env.DB.prepare(
      `UPDATE outreach_cases
       SET status = ?, research_attempts = ?, next_action_at = ?,
           updated_at = ?, last_error = ?
       WHERE id = ?`,
    )
      .bind(
        row.status,
        attempts,
        now + CREDIT_RETRY_DELAY_MS,
        now,
        message,
        row.id,
      )
      .run();
    return;
  }
  const terminal = attempts >= TERMINAL_RESEARCH_ATTEMPTS;
  await env.DB.prepare(
    `UPDATE outreach_cases
     SET status = ?, research_attempts = ?, next_action_at = ?,
         updated_at = ?, last_error = ?
     WHERE id = ?`,
  )
    .bind(
      terminal ? "failed" : row.status,
      attempts,
      terminal ? now : now + RETRY_DELAY_MS,
      now,
      message,
      row.id,
    )
    .run();
}

export async function queueOutreach(
  env: OutreachEnv,
  company: CompanyDefinition,
  job: Job,
  now: number,
): Promise<void> {
  if (env.OUTREACH_ENABLED !== "true") {
    return;
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO outreach_cases (
       company, job_id, job_title, job_url, job_location, status,
       contact_name, contact_title, contact_email, contact_email_status,
       next_action_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'research_queued', ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      company.name,
      job.id,
      job.title,
      job.url,
      job.location ?? null,
      company.contactName ?? null,
      company.contactTitle ?? null,
      company.contactEmail ?? null,
      company.contactEmailStatus ?? null,
      now,
      now,
      now,
    )
    .run();
}

export async function processDueOutreach(
  env: OutreachEnv,
  notify: OutreachNotifier,
  now: number,
): Promise<boolean> {
  if (env.OUTREACH_ENABLED !== "true") {
    return false;
  }
  const row = await claimDueCase(env, now);
  if (!row) {
    return false;
  }
  try {
    switch (row.status) {
      case "research_queued":
        if (
          isVerifiedContactEmailStatus(row.contact_email_status) &&
          row.contact_name &&
          row.contact_title &&
          row.contact_email &&
          isApprovedContactTitle(row.contact_title, row.company)
        ) {
          await createDraft(
            env,
            row,
            {
              name: row.contact_name,
              title: row.contact_title,
              email: row.contact_email,
              emailStatus: row.contact_email_status,
              ...(row.contact_linkedin
                ? { linkedin: row.contact_linkedin }
                : {}),
              score: titleScore(row.contact_title, row.company),
            },
            now,
          );
        } else if (knownContactIsUsable(row)) {
          await startKnownContactReveal(env, row, now);
        } else {
          await startProspectList(env, row, now);
        }
        break;
      case "reveal_pending":
        await pollReveal(env, row, now);
        break;
      case "list_pending":
        await pollList(env, row, now);
        break;
      case "draft_ready":
        await notifyDraft(env, row, notify, now);
        break;
      default:
        break;
    }
    return true;
  } catch (error) {
    await recordResearchFailure(env, row, now, error);
    return true;
  }
}

async function gmailAccessToken(env: OutreachEnv): Promise<string> {
  if (
    !env.GOOGLE_GMAIL_CLIENT_ID ||
    !env.GOOGLE_GMAIL_CLIENT_SECRET ||
    !env.GOOGLE_GMAIL_REFRESH_TOKEN
  ) {
    throw new Error("Gmail OAuth secrets are not configured");
  }
  const body = new URLSearchParams({
    client_id: env.GOOGLE_GMAIL_CLIENT_ID,
    client_secret: env.GOOGLE_GMAIL_CLIENT_SECRET,
    refresh_token: env.GOOGLE_GMAIL_REFRESH_TOKEN,
    grant_type: "refresh_token",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const accessToken =
    isRecord(payload) ? stringValue(payload.access_token) : "";
  if (!response.ok || !accessToken) {
    throw new Error(`Gmail token refresh failed with HTTP ${response.status}`);
  }
  return accessToken;
}

function mimeMessage(row: OutreachCaseRow, sender: string): string {
  if (
    !row.contact_email ||
    !row.draft_subject ||
    !row.draft_text ||
    !row.draft_html ||
    !validEmail(row.contact_email) ||
    !validEmail(sender) ||
    /[\r\n]/.test(row.draft_subject)
  ) {
    throw new Error("Draft contains invalid email fields");
  }
  const safeJobId = row.job_id.replace(/[^a-z0-9]/gi, "").slice(0, 32);
  const boundary = `job-radar-${row.id}-${safeJobId}`;
  const encodedSubject = `=?UTF-8?B?${utf8Base64(row.draft_subject)}?=`;
  return [
    `From: Job Radar User <${sender}>`,
    `To: ${row.contact_email}`,
    `Reply-To: ${sender}`,
    `Subject: ${encodedSubject}`,
    `Message-ID: <job-radar-${row.id}@job-radar.invalid>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    row.draft_text,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    row.draft_html,
    "",
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

async function sendGmail(
  env: OutreachEnv,
  row: OutreachCaseRow,
): Promise<string> {
  const accessToken = await gmailAccessToken(env);
  const raw = utf8Base64Url(mimeMessage(row, env.GMAIL_SENDER_EMAIL));
  const response = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  const payload: unknown = await response.json().catch(() => null);
  const messageId = isRecord(payload) ? stringValue(payload.id) : "";
  if (!response.ok || !messageId) {
    throw new Error(`Gmail send failed with HTTP ${response.status}`);
  }
  return messageId;
}

function htmlPage(title: string, body: string, status = 200): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;background:#f5f3ee;color:#171717;font:16px/1.55 system-ui,sans-serif}
    main{max-width:720px;margin:48px auto;padding:32px;background:#fff;border:1px solid #dedbd3}
    h1{font-size:28px;margin:0 0 24px}dl{display:grid;grid-template-columns:110px 1fr;gap:8px 16px}
    dt{font-weight:700}dd{margin:0}.draft{white-space:pre-wrap;border-top:1px solid #dedbd3;padding-top:24px}
    .actions{display:flex;gap:12px;margin-top:28px}button{padding:12px 18px;border:1px solid #171717;background:#171717;color:#fff;cursor:pointer}
    .reject button{background:#fff;color:#171717}
  </style>
</head>
<body><main>${body}</main></body>
</html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

async function caseForToken(
  env: OutreachEnv,
  token: string,
): Promise<OutreachCaseRow | null> {
  if (token.length < 32 || token.length > 100) {
    return null;
  }
  return env.DB.prepare(
    `SELECT * FROM outreach_cases
     WHERE approval_token_hash = ?
       AND status = 'awaiting_approval'
       AND approval_expires_at >= ?`,
  )
    .bind(await sha256(token), Date.now())
    .first<OutreachCaseRow>();
}

async function reviewPage(
  request: Request,
  env: OutreachEnv,
): Promise<Response> {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const row = await caseForToken(env, token);
  if (
    !row ||
    !row.contact_name ||
    !row.contact_title ||
    !row.contact_email ||
    !row.draft_subject ||
    !row.draft_text
  ) {
    return htmlPage(
      "Draft unavailable",
      "<h1>Draft unavailable</h1><p>This review link is invalid, expired or already used.</p>",
      404,
    );
  }
  return htmlPage(
    "Review outreach draft",
    `<h1>Review outreach draft</h1>
<dl>
  <dt>Company</dt><dd>${escapeHtml(row.company)}</dd>
  <dt>Role</dt><dd>${escapeHtml(row.job_title)}</dd>
  <dt>Recipient</dt><dd>${escapeHtml(row.contact_name)} — ${escapeHtml(row.contact_title)}</dd>
  <dt>Email</dt><dd>${escapeHtml(row.contact_email)} (Wiza verified)</dd>
  <dt>Subject</dt><dd>${escapeHtml(row.draft_subject)}</dd>
</dl>
<p class="draft">${escapeHtml(row.draft_text)}</p>
<div class="actions">
  <form method="post" action="/outreach/approve">
    <input type="hidden" name="token" value="${escapeHtml(token)}">
    <button type="submit">Approve and send</button>
  </form>
  <form class="reject" method="post" action="/outreach/reject">
    <input type="hidden" name="token" value="${escapeHtml(token)}">
    <button type="submit">Reject</button>
  </form>
</div>`,
  );
}

async function approveDraft(
  request: Request,
  env: OutreachEnv,
  notify: OutreachNotifier,
): Promise<Response> {
  const form = await request.formData();
  const token = stringValue(form.get("token"));
  const row = await caseForToken(env, token);
  if (!row) {
    return htmlPage(
      "Draft unavailable",
      "<h1>Draft unavailable</h1><p>This review link is invalid, expired or already used.</p>",
      409,
    );
  }
  const now = Date.now();
  const claimed = await env.DB.prepare(
    `UPDATE outreach_cases
     SET status = 'sending', approved_at = ?, updated_at = ?
     WHERE id = ? AND status = 'awaiting_approval'
     RETURNING *`,
  )
    .bind(now, now, row.id)
    .first<OutreachCaseRow>();
  if (!claimed) {
    return htmlPage(
      "Draft already handled",
      "<h1>Draft already handled</h1><p>No email was sent twice.</p>",
      409,
    );
  }
  try {
    const messageId = await sendGmail(env, claimed);
    await env.DB.prepare(
      `UPDATE outreach_cases
       SET status = 'sent', sent_at = ?, gmail_message_id = ?,
           approval_token_hash = NULL, updated_at = ?, last_error = NULL
       WHERE id = ?`,
    )
      .bind(now, messageId, now, claimed.id)
      .run();
    await notify(
      `✅ <b>Outreach email sent</b>\n${escapeHtml(claimed.company)} — ${escapeHtml(claimed.job_title)}\nTo: ${escapeHtml(claimed.contact_email ?? "")}`,
    );
    return htmlPage(
      "Email sent",
      `<h1>Email sent</h1><p>Your message to ${escapeHtml(claimed.contact_name ?? "the hiring leader")} was sent from ${escapeHtml(env.GMAIL_SENDER_EMAIL)}.</p>`,
    );
  } catch (error) {
    const message = errorMessage(error);
    await env.DB.prepare(
      `UPDATE outreach_cases
       SET status = 'send_failed', approval_token_hash = NULL,
           updated_at = ?, last_error = ?
       WHERE id = ?`,
    )
      .bind(now, message, claimed.id)
      .run();
    return htmlPage(
      "Email not sent",
      "<h1>Email not sent</h1><p>The send failed safely. Job Radar will not retry without a new explicit approval.</p>",
      502,
    );
  }
}

async function rejectDraft(
  request: Request,
  env: OutreachEnv,
  notify: OutreachNotifier,
): Promise<Response> {
  const form = await request.formData();
  const token = stringValue(form.get("token"));
  const row = await caseForToken(env, token);
  if (!row) {
    return htmlPage(
      "Draft unavailable",
      "<h1>Draft unavailable</h1><p>This review link is invalid, expired or already used.</p>",
      409,
    );
  }
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE outreach_cases
     SET status = 'rejected', rejected_at = ?, approval_token_hash = NULL,
         updated_at = ?
     WHERE id = ? AND status = 'awaiting_approval'`,
  )
    .bind(now, now, row.id)
    .run();
  await notify(
    `🛑 <b>Outreach draft rejected</b>\n${escapeHtml(row.company)} — ${escapeHtml(row.job_title)}`,
  );
  return htmlPage(
    "Draft rejected",
    "<h1>Draft rejected</h1><p>No email was sent.</p>",
  );
}

export async function handleOutreachRequest(
  request: Request,
  env: OutreachEnv,
  notify: OutreachNotifier,
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith("/outreach/")) {
    return null;
  }
  if (env.OUTREACH_ENABLED !== "true") {
    return htmlPage(
      "Outreach unavailable",
      "<h1>Outreach unavailable</h1><p>The outreach workflow is not enabled.</p>",
      503,
    );
  }
  if (request.method === "GET" && pathname === "/outreach/review") {
    return reviewPage(request, env);
  }
  if (request.method === "POST" && pathname === "/outreach/approve") {
    return approveDraft(request, env, notify);
  }
  if (request.method === "POST" && pathname === "/outreach/reject") {
    return rejectDraft(request, env, notify);
  }
  return new Response("Method not allowed", {
    status: 405,
    headers: { Allow: "GET, POST" },
  });
}

export async function outreachHealth(env: OutreachEnv): Promise<{
  enabled: boolean;
  researching: number;
  awaitingApproval: number;
  sent: number;
  failed: number;
}> {
  if (env.OUTREACH_ENABLED !== "true") {
    return {
      enabled: false,
      researching: 0,
      awaitingApproval: 0,
      sent: 0,
      failed: 0,
    };
  }
  const result = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN status IN (
         'research_queued', 'reveal_pending', 'list_pending', 'draft_ready'
       ) THEN 1 ELSE 0 END) AS researching,
       SUM(CASE WHEN status = 'awaiting_approval' THEN 1 ELSE 0 END)
         AS awaiting_approval,
       SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
       SUM(CASE WHEN status IN ('failed', 'send_failed') THEN 1 ELSE 0 END)
         AS failed
     FROM outreach_cases`,
  ).first<{
    researching: number | null;
    awaiting_approval: number | null;
    sent: number | null;
    failed: number | null;
  }>();
  return {
    enabled: true,
    researching: result?.researching ?? 0,
    awaitingApproval: result?.awaiting_approval ?? 0,
    sent: result?.sent ?? 0,
    failed: result?.failed ?? 0,
  };
}
