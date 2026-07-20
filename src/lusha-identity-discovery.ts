import { isApprovedContactTitle } from "./outreach";

export interface LushaIdentityDiscoveryEnv {
  readonly DB: D1Database;
  readonly LUSHA_API_KEY: string;
}

export interface LushaIdentityTarget {
  readonly company: string;
  readonly domain: string;
}

interface DiscoveryRow {
  company: string;
  company_domain: string;
  phase: "recruiting" | "people";
}

export interface LushaIdentityDiscoveryHealth {
  enabled: boolean;
  queued: number;
  candidatesFound: number;
  notFound: number;
  failed: number;
  creditsUsed: number;
}

const BASE_URL = "https://api.lusha.com/v3";
const QUEUE_VERSION = "2026-07-19.1";
const ACCOUNT_CREDIT_LIMIT = 40;
const MIN_PROSPECT_PAGE_SIZE = 10;
const CLAIM_TTL_MS = 60_000;
const MAX_PER_INVOCATION = 5;

const RECRUITING_TITLES = [
  "Global Head of Talent Acquisition",
  "Head of Global Talent Acquisition",
  "Head of Talent Acquisition",
  "Global Head of Recruiting",
  "Head of Global Recruiting",
  "Head of Recruiting",
  "Global Head of Recruitment",
  "Head of Recruitment",
  "VP Talent Acquisition",
  "Vice President Talent Acquisition",
  "VP Recruiting",
  "Vice President Recruiting",
  "VP Recruitment",
  "Vice President Recruitment",
  "Head of Talent",
] as const;

const PEOPLE_TITLES = [
  "Chief People Officer",
  "Chief Human Resources Officer",
  "CHRO",
  "Global Head of People",
  "Head of People",
  "Global Head of Human Resources",
  "Head of Human Resources",
  "VP People",
  "Vice President People",
  "VP Human Resources",
  "Vice President Human Resources",
  "Chief People and Culture Officer",
  "Chief People & Culture Officer",
  "Head of People and Talent",
] as const;

export const LUSHA_IDENTITY_TARGETS: readonly LushaIdentityTarget[] = [];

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

function normalizedDomain(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0] ?? ""
  );
}

function previewName(value: Record<string, unknown>): string {
  return (
    text(value.fullName) ||
    [text(value.firstName), text(value.lastName)].filter(Boolean).join(" ")
  );
}

function previewTitle(value: Record<string, unknown>): string {
  return isRecord(value.jobTitle)
    ? text(value.jobTitle.title)
    : text(value.title);
}

function previewDomain(value: Record<string, unknown>): string {
  if (!isRecord(value.company)) {
    return "";
  }
  return normalizedDomain(text(value.company.domain));
}

function previewLinkedIn(value: Record<string, unknown>): string {
  if (isRecord(value.socialLinks)) {
    return text(value.socialLinks.linkedin);
  }
  return text(value.linkedinUrl);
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

function recruitingTitle(title: string): boolean {
  return /(talent acquisition|recruiting|recruitment)/i.test(title) ||
    (/head of talent/i.test(title) && !/people/i.test(title));
}

function wholeRecruitingFunction(title: string): boolean {
  return (
    recruitingTitle(title) &&
    !/\b(talent|recruiting|recruitment)\s+(advisory|intelligence)\b/i.test(
      title,
    ) &&
    !/\b(business|technical|engineering|executive|commercial|sales|gtm|go[- ]to[- ]market|product|design|university|campus|early career)\s+(talent acquisition|recruiting|recruitment)\b/i.test(
      title,
    )
  );
}

function titleScore(title: string, company: string): number {
  if (!isApprovedContactTitle(title, company)) {
    return 0;
  }
  const normalized = title.toLowerCase();
  const globalBonus = /\bglobal\b/.test(normalized) ? 10 : 0;
  if (recruitingTitle(title) && /\b(chief|vp|vice president)\b/.test(normalized)) {
    return 120 + globalBonus;
  }
  if (recruitingTitle(title) && /\bhead\b/.test(normalized)) {
    return 110 + globalBonus;
  }
  if (/chief people|chief human resources|\bchro\b/.test(normalized)) {
    return 90;
  }
  if (/\b(vp|vice president)\b/.test(normalized)) {
    return 80 + globalBonus;
  }
  return 70 + globalBonus;
}

export function chooseIdentityPreview(
  results: readonly unknown[],
  target: LushaIdentityTarget,
  phase: DiscoveryRow["phase"],
): Record<string, unknown> | null {
  const expectedDomain = normalizedDomain(target.domain);
  const candidates = results
    .filter(isRecord)
    .filter((result) => {
      const actualDomain = previewDomain(result);
      const title = previewTitle(result);
      return (
        (actualDomain === expectedDomain ||
          actualDomain.endsWith(`.${expectedDomain}`)) &&
        isApprovedContactTitle(title, target.company) &&
        (!recruitingTitle(title) || wholeRecruitingFunction(title)) &&
        (phase === "people" || wholeRecruitingFunction(title))
      );
    })
    .sort(
      (left, right) =>
        titleScore(previewTitle(right), target.company) -
        titleScore(previewTitle(left), target.company),
    );
  return candidates[0] ?? null;
}

async function getSetting(
  env: LushaIdentityDiscoveryEnv,
  key: string,
): Promise<string> {
  return (
    (await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(key)
      .first<string>("value")) ?? ""
  );
}

async function setSetting(
  env: LushaIdentityDiscoveryEnv,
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

export async function synchronizeLushaIdentityDiscovery(
  env: LushaIdentityDiscoveryEnv,
  now: number,
): Promise<void> {
  if (
    (await getSetting(env, "lusha_identity_discovery_version")) ===
    QUEUE_VERSION
  ) {
    return;
  }
  await env.DB.batch(
    LUSHA_IDENTITY_TARGETS.map((target) =>
      env.DB.prepare(
        `INSERT INTO lusha_identity_discovery (
           company, company_domain, phase, status, created_at, updated_at
         ) VALUES (?, ?, 'recruiting', 'queued', ?, ?)
         ON CONFLICT(company) DO UPDATE SET
           company_domain = excluded.company_domain,
           phase = 'recruiting',
           status = 'queued',
           discovered_name = NULL,
           discovered_title = NULL,
           discovered_linkedin = NULL,
           lusha_contact_id = NULL,
           expected_reveal_credits = NULL,
           search_credits = 0,
           last_error = NULL,
           updated_at = excluded.updated_at`,
      ).bind(target.company, target.domain, now, now),
    ),
  );
  await setSetting(
    env,
    "lusha_identity_discovery_version",
    QUEUE_VERSION,
    now,
  );
}

async function prospect(
  env: LushaIdentityDiscoveryEnv,
  row: DiscoveryRow,
  resultLimit: number,
): Promise<Record<string, unknown>> {
  if (!env.LUSHA_API_KEY) {
    throw new Error("Lusha API key is not configured");
  }
  const titles = row.phase === "recruiting" ? RECRUITING_TITLES : PEOPLE_TITLES;
  const response = await fetch(`${BASE_URL}/contacts/prospecting`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      api_key: env.LUSHA_API_KEY,
    },
    body: JSON.stringify({
      pagination: { page: 0, size: Math.min(resultLimit, 10) },
      filters: {
        contacts: { include: { jobTitles: titles } },
        companies: { include: { domains: [row.company_domain] } },
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(payload)) {
    const message = isRecord(payload)
      ? text(payload.message).replace(/[\r\n]+/g, " ").slice(0, 200)
      : "";
    throw new Error(
      `Lusha prospecting failed with HTTP ${response.status}${message ? `: ${message}` : ""}`,
    );
  }
  return payload;
}

async function processOneIdentityDiscovery(
  env: LushaIdentityDiscoveryEnv,
  now: number,
): Promise<number> {
  if ((await getSetting(env, "lusha_identity_discovery_enabled")) !== "1") {
    return 0;
  }
  const lock = await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('lusha_identity_discovery_claim_until', ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value, updated_at = excluded.updated_at
     WHERE CAST(settings.value AS INTEGER) <= ?
     RETURNING value`,
  )
    .bind(String(now + CLAIM_TTL_MS), now, now)
    .first<string>("value");
  if (!lock) {
    return 0;
  }
  try {
    const [verificationCredits, discoveryCredits] = await Promise.all([
      getSetting(env, "lusha_first_round_credits_used"),
      getSetting(env, "lusha_identity_discovery_credits_used"),
    ]);
    const remainingCredits =
      ACCOUNT_CREDIT_LIMIT -
      integer(verificationCredits) -
      integer(discoveryCredits);
    if (remainingCredits <= 0) {
      await setSetting(env, "lusha_identity_discovery_enabled", "0", now);
      return 0;
    }
    if (remainingCredits < MIN_PROSPECT_PAGE_SIZE) {
      await setSetting(env, "lusha_identity_discovery_enabled", "0", now);
      return 0;
    }

    const row = await env.DB.prepare(
      `UPDATE lusha_identity_discovery
       SET status = 'searching', updated_at = ?
       WHERE company = (
         SELECT company FROM lusha_identity_discovery
         WHERE status = 'queued'
            OR (status = 'searching' AND updated_at <= ?)
         ORDER BY CASE phase WHEN 'recruiting' THEN 0 ELSE 1 END, company
         LIMIT 1
       )
       RETURNING company, company_domain, phase`,
    )
      .bind(now, now - CLAIM_TTL_MS)
      .first<DiscoveryRow>();
    if (!row) {
      await setSetting(env, "lusha_identity_discovery_enabled", "0", now);
      return 0;
    }

    const target = LUSHA_IDENTITY_TARGETS.find(
      (candidate) => candidate.company === row.company,
    );
    if (!target) {
      throw new Error(`Unexpected Lusha identity target: ${row.company}`);
    }

    const payload = await prospect(env, row, remainingCredits);
    const billing = isRecord(payload.billing) ? payload.billing : {};
    const charged = integer(billing.creditsCharged);
    const results = Array.isArray(payload.results) ? payload.results : [];
    const selected = chooseIdentityPreview(results, target, row.phase);
    const previous = integer(discoveryCredits);
    await setSetting(
      env,
      "lusha_identity_discovery_credits_used",
      String(previous + charged),
      now,
    );

    if (!selected && row.phase === "recruiting") {
      await env.DB.prepare(
        `UPDATE lusha_identity_discovery
         SET phase = 'people', status = 'queued',
             search_credits = search_credits + ?,
             updated_at = ?, last_error = NULL
         WHERE company = ?`,
      )
        .bind(charged, now, row.company)
        .run();
      return 1;
    }
    if (!selected) {
      await env.DB.prepare(
        `UPDATE lusha_identity_discovery
         SET status = 'not_found', search_credits = search_credits + ?,
             updated_at = ?, last_error = ?
         WHERE company = ?`,
      )
        .bind(
          charged,
          now,
          "No approved current Recruiting/TA or People/HR leader matched",
          row.company,
        )
        .run();
      return 1;
    }

    const name = previewName(selected);
    const title = previewTitle(selected);
    const id = text(selected.id) || text(selected.contactId);
    if (!name || !title || !id) {
      throw new Error("Lusha returned an incomplete identity preview");
    }
    await env.DB.prepare(
      `UPDATE lusha_identity_discovery
       SET status = 'candidate_found', discovered_name = ?,
           discovered_title = ?, discovered_linkedin = ?,
           lusha_contact_id = ?, expected_reveal_credits = ?,
           search_credits = search_credits + ?, updated_at = ?,
           last_error = NULL
       WHERE company = ?`,
    )
      .bind(
        name,
        title,
        previewLinkedIn(selected) || null,
        id,
        revealCost(selected),
        charged,
        now,
        row.company,
      )
      .run();
    return 1;
  } catch (error) {
    const message = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, 500);
    await env.DB.prepare(
      `UPDATE lusha_identity_discovery
       SET status = 'failed', updated_at = ?, last_error = ?
       WHERE status = 'searching'`,
    )
      .bind(now, message)
      .run();
    throw error;
  } finally {
    await setSetting(
      env,
      "lusha_identity_discovery_claim_until",
      "0",
      now,
    );
  }
}

export async function processLushaIdentityDiscovery(
  env: LushaIdentityDiscoveryEnv,
  now: number,
): Promise<number> {
  let processed = 0;
  for (let index = 0; index < MAX_PER_INVOCATION; index += 1) {
    const result = await processOneIdentityDiscovery(env, now);
    if (result === 0) {
      break;
    }
    processed += result;
  }
  return processed;
}

export async function lushaIdentityDiscoveryHealth(
  env: LushaIdentityDiscoveryEnv,
): Promise<LushaIdentityDiscoveryHealth> {
  const [enabled, credits, counts] = await Promise.all([
    getSetting(env, "lusha_identity_discovery_enabled"),
    getSetting(env, "lusha_identity_discovery_credits_used"),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status IN ('queued', 'searching') THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN status = 'candidate_found' THEN 1 ELSE 0 END) AS candidates,
         SUM(CASE WHEN status = 'not_found' THEN 1 ELSE 0 END) AS not_found,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM lusha_identity_discovery`,
    ).first<{
      queued: number | null;
      candidates: number | null;
      not_found: number | null;
      failed: number | null;
    }>(),
  ]);
  return {
    enabled: enabled === "1",
    queued: counts?.queued ?? 0,
    candidatesFound: counts?.candidates ?? 0,
    notFound: counts?.not_found ?? 0,
    failed: counts?.failed ?? 0,
    creditsUsed: integer(credits),
  };
}
