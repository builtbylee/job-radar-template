import {
  isApprovedContactTitle,
  namesReferToSamePerson,
} from "./outreach";

export interface LushaVerificationEnv {
  readonly DB: D1Database;
  readonly LUSHA_API_KEY: string;
}

export interface LushaCandidate {
  readonly company: string;
  readonly contactName: string;
  readonly contactTitle: string;
  readonly companyDomains: readonly string[];
  readonly linkedIn?: string;
  readonly candidateEmail?: string;
}

interface VerificationRow {
  company: string;
  contact_name: string;
  contact_title: string;
  company_domains: string;
  linkedin_url: string | null;
  status: "queued" | "searched";
  lusha_contact_id: string | null;
  expected_reveal_credits: number | null;
}

export interface LushaVerificationHealth {
  enabled: boolean;
  queued: number;
  searched: number;
  verified: number;
  notFound: number;
  mismatch: number;
  failed: number;
  creditsUsed: number;
}

const BASE_URL = "https://api.lusha.com/v3";
const QUEUE_VERSION = "2026-07-19.13";
const CREDIT_LIMIT = 40;

export const LUSHA_FIRST_ROUND_CANDIDATES: readonly LushaCandidate[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function validEmail(value: string): boolean {
  return (
    value.length <= 254 &&
    !/[\r\n]/.test(value) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

function normalizeDomain(value: string): string {
  return (
    value
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
      .split("/")[0] ?? ""
  );
}

function domainMatches(
  company: unknown,
  expectedDomains: readonly string[],
): boolean {
  if (!isRecord(company)) {
    return false;
  }
  const actual = normalizeDomain(text(company.domain));
  return expectedDomains.some((domain) => {
    const expected = normalizeDomain(domain);
    return actual === expected || actual.endsWith(`.${expected}`);
  });
}

function contactName(value: Record<string, unknown>): string {
  return (
    text(value.fullName) ||
    [text(value.firstName), text(value.lastName)].filter(Boolean).join(" ")
  );
}

function contactTitle(value: Record<string, unknown>): string {
  return isRecord(value.jobTitle)
    ? text(value.jobTitle.title)
    : text(value.title);
}

function workEmail(value: Record<string, unknown>): string {
  const emails = Array.isArray(value.emails) ? value.emails : [];
  for (const candidate of emails) {
    if (!isRecord(candidate) || text(candidate.type) !== "work") {
      continue;
    }
    const email = text(candidate.email);
    if (validEmail(email)) {
      return email;
    }
  }
  return "";
}

function revealCost(value: Record<string, unknown>): number | null {
  const options = Array.isArray(value.canReveal) ? value.canReveal : [];
  for (const option of options) {
    if (isRecord(option) && option.field === "emails") {
      return integer(option.credits);
    }
  }
  const available = Array.isArray(value.has) ? value.has : [];
  return available.includes("emails") ? 1 : null;
}

export function previewMatchesCandidate(
  preview: Record<string, unknown>,
  candidate: LushaCandidate,
): boolean {
  const name = contactName(preview);
  const title = contactTitle(preview);
  return (
    namesReferToSamePerson(candidate.contactName, name) &&
    isApprovedContactTitle(title, candidate.company) &&
    domainMatches(preview.company, candidate.companyDomains)
  );
}

export function enrichedContact(
  result: Record<string, unknown>,
  candidate: LushaCandidate,
): {
  name: string;
  title: string;
  email: string;
  linkedIn: string;
} | null {
  const email = workEmail(result);
  if (!email || !previewMatchesCandidate(result, candidate)) {
    return null;
  }
  const social = isRecord(result.socialLinks) ? result.socialLinks : {};
  return {
    name: contactName(result),
    title: contactTitle(result),
    email,
    linkedIn: text(social.linkedin),
  };
}

function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

async function request(
  env: LushaVerificationEnv,
  path: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!env.LUSHA_API_KEY) {
    throw new Error("Lusha API key is not configured");
  }
  const response = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      api_key: env.LUSHA_API_KEY,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(payload)) {
    const message = isRecord(payload)
      ? text(payload.message).replace(/[\r\n]+/g, " ").slice(0, 200)
      : "";
    throw new Error(
      `Lusha request failed with HTTP ${response.status}${message ? `: ${message}` : ""}`,
    );
  }
  return payload;
}

async function getSetting(
  env: LushaVerificationEnv,
  key: string,
): Promise<string> {
  return (
    (await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(key)
      .first<string>("value")) ?? ""
  );
}

async function setSetting(
  env: LushaVerificationEnv,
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

export async function synchronizeLushaFirstRound(
  env: LushaVerificationEnv,
  now: number,
): Promise<void> {
  if ((await getSetting(env, "lusha_first_round_version")) === QUEUE_VERSION) {
    return;
  }
  const statements = LUSHA_FIRST_ROUND_CANDIDATES.map((candidate) =>
    env.DB.prepare(
      `INSERT INTO lusha_contact_verifications (
         company, contact_name, contact_title, company_domains, linkedin_url,
         enabled, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 1, 'queued', ?, ?)
       ON CONFLICT(company) DO UPDATE SET
         contact_name = excluded.contact_name,
         contact_title = excluded.contact_title,
         company_domains = excluded.company_domains,
         linkedin_url = excluded.linkedin_url,
         enabled = 1,
         status = 'queued',
         lusha_contact_id = NULL,
         expected_reveal_credits = NULL,
         verified_name = NULL,
         verified_title = NULL,
         verified_email = NULL,
         verified_linkedin = NULL,
         verified_at = NULL,
         search_credits = 0,
         enrich_credits = 0,
         last_error = NULL,
         updated_at = excluded.updated_at
       WHERE lusha_contact_verifications.contact_name <> excluded.contact_name
          OR lusha_contact_verifications.contact_title <> excluded.contact_title
          OR lusha_contact_verifications.company_domains <> excluded.company_domains
          OR COALESCE(lusha_contact_verifications.linkedin_url, '') <>
             COALESCE(excluded.linkedin_url, '')`,
    ).bind(
      candidate.company,
      candidate.contactName,
      candidate.contactTitle,
      JSON.stringify(candidate.companyDomains),
      candidate.linkedIn ?? null,
      now,
      now,
    ),
  );
  await env.DB.batch(statements);
  await setSetting(env, "lusha_first_round_version", QUEUE_VERSION, now);
}

function candidateFromRow(row: VerificationRow): LushaCandidate {
  const domains: unknown = JSON.parse(row.company_domains);
  if (
    !Array.isArray(domains) ||
    domains.length === 0 ||
    !domains.every((domain) => typeof domain === "string" && domain.trim())
  ) {
    throw new Error(`Invalid Lusha company domains for ${row.company}`);
  }
  return {
    company: row.company,
    contactName: row.contact_name,
    contactTitle: row.contact_title,
    companyDomains: domains,
    linkedIn: row.linkedin_url ?? undefined,
    candidateEmail: LUSHA_FIRST_ROUND_CANDIDATES.find(
      (item) => item.company === row.company,
    )?.candidateEmail,
  };
}

async function runSearch(
  env: LushaVerificationEnv,
  rows: readonly VerificationRow[],
  now: number,
  useCandidateEmail = false,
): Promise<number> {
  const payload = await request(env, "/contacts/search", {
    contacts: rows.map((row) => {
      const candidate = candidateFromRow(row);
      if (useCandidateEmail && candidate.candidateEmail) {
        return {
          clientReferenceId: row.company,
          email: candidate.candidateEmail,
        };
      }
      if (candidate.linkedIn) {
        return {
          clientReferenceId: row.company,
          linkedinUrl: candidate.linkedIn,
        };
      }
      return {
        clientReferenceId: row.company,
        ...splitName(row.contact_name),
        companyName: row.company,
        companyDomain: candidate.companyDomains[0],
      };
    }),
    options: { includePartialProfiles: true },
  });
  const billing = isRecord(payload.billing) ? payload.billing : {};
  const credits = integer(billing.creditsCharged);
  const results = Array.isArray(payload.results) ? payload.results : [];
  const byCompany = new Map<string, Record<string, unknown>>();
  for (const result of results) {
    if (isRecord(result)) {
      byCompany.set(text(result.clientReferenceId), result);
    }
  }

  await env.DB.batch(
    rows.map((row) => {
      const result = byCompany.get(row.company);
      const candidate = candidateFromRow(row);
      if (!result || isRecord(result.error)) {
        return env.DB.prepare(
          `UPDATE lusha_contact_verifications
           SET status = 'not_found', search_credits = ?,
               updated_at = ?, last_error = ?
           WHERE company = ?`,
        ).bind(
          credits,
          now,
          "Lusha search did not find the expected contact",
          row.company,
        );
      }
      const id = text(result.id);
      const cost = revealCost(result);
      if (!id || cost === null || !previewMatchesCandidate(result, candidate)) {
        return env.DB.prepare(
          `UPDATE lusha_contact_verifications
           SET status = 'mismatch', search_credits = ?,
               updated_at = ?, last_error = ?
           WHERE company = ?`,
        ).bind(
          credits,
          now,
          "Lusha preview did not match the approved name, company and title",
          row.company,
        );
      }
      return env.DB.prepare(
        `UPDATE lusha_contact_verifications
         SET status = 'searched', lusha_contact_id = ?,
             expected_reveal_credits = ?, search_credits = ?,
             updated_at = ?, last_error = NULL
         WHERE company = ?`,
      ).bind(id, cost, credits, now, row.company);
    }),
  );
  const previousCredits = integer(
    await getSetting(env, "lusha_first_round_credits_used"),
  );
  await setSetting(
    env,
    "lusha_first_round_credits_used",
    String(previousCredits + credits),
    now,
  );
  return rows.length;
}

async function runEnrichment(
  env: LushaVerificationEnv,
  rows: readonly VerificationRow[],
  now: number,
): Promise<number> {
  const used = integer(await getSetting(env, "lusha_first_round_credits_used"));
  const discoveryUsed = integer(
    await getSetting(env, "lusha_identity_discovery_credits_used"),
  );
  const selected: VerificationRow[] = [];
  let expectedTotal = used + discoveryUsed;
  for (const row of rows) {
    const expected = row.expected_reveal_credits ?? 1;
    if (expectedTotal + expected > CREDIT_LIMIT) {
      break;
    }
    selected.push(row);
    expectedTotal += expected;
  }
  if (selected.length === 0) {
    await setSetting(env, "lusha_first_round_enabled", "0", now);
    throw new Error("Lusha credit ceiling prevented enrichment");
  }

  const payload = await request(env, "/contacts/enrich", {
    ids: selected.map((row) => row.lusha_contact_id),
    reveal: ["emails"],
  });
  const billing = isRecord(payload.billing) ? payload.billing : {};
  const enrichCredits = integer(billing.creditsCharged);
  const results = Array.isArray(payload.results) ? payload.results : [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const result of results) {
    if (isRecord(result)) {
      byId.set(text(result.id), result);
    }
  }

  const statements: D1PreparedStatement[] = [];
  for (const row of selected) {
    const result = row.lusha_contact_id
      ? byId.get(row.lusha_contact_id)
      : undefined;
    const contact = result
      ? enrichedContact(result, candidateFromRow(row))
      : null;
    if (!contact) {
      statements.push(
        env.DB.prepare(
          `UPDATE lusha_contact_verifications
           SET status = 'not_found', enrich_credits = ?,
               updated_at = ?, last_error = ?
           WHERE company = ?`,
        ).bind(
          enrichCredits,
          now,
          "Lusha did not return a matching work email",
          row.company,
        ),
      );
      continue;
    }
    statements.push(
      env.DB.prepare(
        `UPDATE lusha_contact_verifications
         SET status = 'verified', verified_name = ?, verified_title = ?,
             verified_email = ?, verified_linkedin = ?, verified_at = ?,
             enrich_credits = ?, updated_at = ?, last_error = NULL
         WHERE company = ?`,
      ).bind(
        contact.name,
        contact.title,
        contact.email,
        contact.linkedIn || null,
        now,
        enrichCredits,
        now,
        row.company,
      ),
      env.DB.prepare(
        `UPDATE companies
         SET contact_name = ?, contact_title = ?, contact_email = ?,
             contact_email_status = 'valid'
         WHERE name = ?
           AND COALESCE(contact_email_status, '') <> 'user_verified'`,
      ).bind(contact.name, contact.title, contact.email, row.company),
    );
  }
  await env.DB.batch(statements);
  const totalCredits = used + enrichCredits;
  await setSetting(
    env,
    "lusha_first_round_credits_used",
    String(totalCredits),
    now,
  );
  await setSetting(env, "lusha_first_round_enabled", "0", now);
  console.log(JSON.stringify({
    event: "lusha_first_round_completed",
    submitted: selected.length,
    creditsUsed: totalCredits,
  }));
  return selected.length;
}

export async function processLushaFirstRound(
  env: LushaVerificationEnv,
  now: number,
): Promise<number> {
  if ((await getSetting(env, "lusha_first_round_enabled")) !== "1") {
    return 0;
  }
  const columns = `company, contact_name, contact_title, company_domains,
    linkedin_url, status, lusha_contact_id, expected_reveal_credits`;
  const queued = await env.DB.prepare(
    `SELECT ${columns} FROM lusha_contact_verifications
     WHERE enabled = 1 AND status = 'queued' ORDER BY company`,
  ).all<VerificationRow>();
  if (queued.results.length > 0) {
    return runSearch(env, queued.results, now);
  }
  const searched = await env.DB.prepare(
    `SELECT ${columns} FROM lusha_contact_verifications
     WHERE enabled = 1 AND status = 'searched' ORDER BY company`,
  ).all<VerificationRow>();
  if (searched.results.length > 0) {
    return runEnrichment(env, searched.results, now);
  }
  if ((await getSetting(env, "lusha_first_round_email_retry")) === "1") {
    const retryable = await env.DB.prepare(
      `SELECT ${columns} FROM lusha_contact_verifications
       WHERE enabled = 1 AND status IN ('not_found', 'mismatch')
       ORDER BY company`,
    ).all<VerificationRow>();
    const withCandidateEmail = retryable.results.filter(
      (row) => candidateFromRow(row).candidateEmail,
    );
    await setSetting(env, "lusha_first_round_email_retry", "0", now);
    if (withCandidateEmail.length > 0) {
      return runSearch(env, withCandidateEmail, now, true);
    }
  }
  await setSetting(env, "lusha_first_round_enabled", "0", now);
  return 0;
}

export async function lushaVerificationHealth(
  env: LushaVerificationEnv,
): Promise<LushaVerificationHealth> {
  const [enabled, credits, counts] = await Promise.all([
    getSetting(env, "lusha_first_round_enabled"),
    getSetting(env, "lusha_first_round_credits_used"),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN status = 'searched' THEN 1 ELSE 0 END) AS searched,
         SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) AS verified,
         SUM(CASE WHEN status = 'not_found' THEN 1 ELSE 0 END) AS not_found,
         SUM(CASE WHEN status = 'mismatch' THEN 1 ELSE 0 END) AS mismatch,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM lusha_contact_verifications WHERE enabled = 1`,
    ).first<{
      queued: number | null;
      searched: number | null;
      verified: number | null;
      not_found: number | null;
      mismatch: number | null;
      failed: number | null;
    }>(),
  ]);
  return {
    enabled: enabled === "1",
    queued: counts?.queued ?? 0,
    searched: counts?.searched ?? 0,
    verified: counts?.verified ?? 0,
    notFound: counts?.not_found ?? 0,
    mismatch: counts?.mismatch ?? 0,
    failed: counts?.failed ?? 0,
    creditsUsed: integer(credits),
  };
}
