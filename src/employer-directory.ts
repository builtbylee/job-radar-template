import {
  CATALOG_VERSION,
  COMPANIES,
  WATCHLIST_COMPANIES,
  WATCHLIST_VERSION,
} from "./companies";

export const EMPLOYER_SECTORS = [
  "AI & machine learning",
  "Cybersecurity",
  "Developer tools & cloud",
  "Enterprise software",
  "Financial services",
  "Hardware & semiconductors",
  "Consumer & collaboration",
  "Other technology",
] as const;

export type EmployerSector = (typeof EMPLOYER_SECTORS)[number];

export interface EmployerDirectoryEntry {
  readonly key: string;
  readonly displayName: string;
  readonly sourceType: "company" | "watchlist";
  readonly provider: string | null;
  readonly identifier: string | null;
  readonly careersUrl: string | null;
  readonly watchlistUrl: string | null;
  readonly sectors: readonly EmployerSector[];
  readonly sourceVersion: string;
}

const FINANCIAL = new Set([
  "Adyen", "Airwallex", "Brex", "Checkout.com", "Chime", "Circle",
  "Coinbase", "Curve", "GoCardless", "Klarna", "Marqeta", "Mercury",
  "Monzo", "Plaid", "Ramp", "Revolut", "Ripple", "Robinhood", "Stripe",
  "Wise",
]);

const CYBERSECURITY = new Set([
  "Aikido Security", "Arctic Wolf", "Chainguard", "Check Point",
  "Cloudflare", "CrowdStrike", "CyberArk", "CybaVerse", "Cyera",
  "DigiCert", "Exaforce", "Fortinet", "HackerOne", "Immersive Labs",
  "Island", "Netskope", "Okta", "Palo Alto Networks", "Ping Identity",
  "Rubrik", "SentinelOne", "Snyk", "Sophos", "Tanium", "Tenable",
  "Wiz", "Zscaler",
]);

const AI = new Set([
  "AI21 Labs", "Anthropic", "Cohere", "CuspAI", "Dataiku", "Decagon",
  "ElevenLabs", "Faculty AI", "Fireworks AI", "Glean", "Granola",
  "Hugging Face", "Insilico Medicine", "Isomorphic Labs", "LangChain",
  "Luminance", "Mistral AI", "OpenAI", "Oratomic", "Perplexity",
  "PhysicsX", "PolyAI", "SambaNova", "Synthesia", "Tessl",
  "Together AI", "Wayve",
]);

const HARDWARE = new Set([
  "AMD", "Arm", "Cerebras", "D-Wave", "Etched", "Hailo", "Intel",
  "IonQ", "Micron", "NVIDIA", "Samsung Electronics", "SK hynix",
  "Tenstorrent", "YMTC",
]);

const CONSUMER = new Set([
  "Asana", "Autodesk", "Canva", "Discord", "Linear", "Miro", "Nothing",
  "Pinterest", "Reddit", "Retool", "Spotify", "Twitch", "Zendesk", "Zoom",
]);

const DEVELOPER = new Set([
  "Akamai", "Arista Networks", "CircleCI", "ClickHouse", "Cockroach Labs",
  "Confluent", "Databricks", "Datadog", "DigitalOcean", "Docker", "Elastic",
  "GitHub", "GitLab", "Grafana Labs", "HashiCorp", "Heroku", "MongoDB",
  "NetApp", "Netlify", "New Relic", "n8n", "Postman", "Redis",
  "Snowflake", "Splunk", "Supabase", "Vercel",
]);

const ENTERPRISE = new Set([
  "Adobe", "Atlassian", "Box", "Datadog", "DocuSign", "Dropbox",
  "HubSpot", "Intercom", "Monday.com", "Notion", "Okta", "Oracle",
  "Salesforce", "SAP", "ServiceNow", "Slack", "Workday",
]);

function sectorsFor(name: string): readonly EmployerSector[] {
  const sectors: EmployerSector[] = [];
  if (FINANCIAL.has(name)) sectors.push("Financial services");
  if (CYBERSECURITY.has(name)) sectors.push("Cybersecurity");
  if (AI.has(name)) sectors.push("AI & machine learning");
  if (HARDWARE.has(name)) sectors.push("Hardware & semiconductors");
  if (CONSUMER.has(name)) sectors.push("Consumer & collaboration");
  if (DEVELOPER.has(name)) sectors.push("Developer tools & cloud");
  if (ENTERPRISE.has(name)) sectors.push("Enterprise software");
  if (sectors.length === 0) sectors.push("Other technology");
  return sectors;
}

export const EMPLOYER_DIRECTORY: readonly EmployerDirectoryEntry[] = [
  ...COMPANIES.map((company) => ({
    key: `company:${company.name}`,
    displayName: company.displayName ?? company.name,
    sourceType: "company" as const,
    provider: company.provider,
    identifier: company.identifier,
    careersUrl: null,
    watchlistUrl: null,
    sectors: sectorsFor(company.displayName ?? company.name),
    sourceVersion: CATALOG_VERSION,
  })),
  ...WATCHLIST_COMPANIES.map((company) => ({
    key: `watchlist:${company.name}`,
    displayName: company.name,
    sourceType: "watchlist" as const,
    provider: null,
    identifier: null,
    careersUrl: null,
    watchlistUrl: company.url,
    sectors: sectorsFor(company.name),
    sourceVersion: WATCHLIST_VERSION,
  })),
];

export interface EmployerDirectoryEnv {
  readonly DB: D1Database;
}

export async function synchronizeEmployerDirectory(
  env: EmployerDirectoryEnv,
  now: number,
): Promise<void> {
  const version = `${CATALOG_VERSION}|${WATCHLIST_VERSION}`;
  const current = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind("employer_directory_version")
    .first<string>("value");
  if (current === version) return;

  const statements: D1PreparedStatement[] = [
    env.DB.prepare("UPDATE employer_directory SET enabled = 0"),
  ];
  for (const entry of EMPLOYER_DIRECTORY) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO employer_directory (
           directory_key, display_name, source_type, provider, identifier,
           careers_url, watchlist_url, source_version, enabled, created_at,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(directory_key) DO UPDATE SET
           display_name = excluded.display_name,
           source_type = excluded.source_type,
           provider = excluded.provider,
           identifier = excluded.identifier,
           careers_url = excluded.careers_url,
           watchlist_url = excluded.watchlist_url,
           source_version = excluded.source_version,
           enabled = 1,
           updated_at = excluded.updated_at`,
      ).bind(
        entry.key,
        entry.displayName,
        entry.sourceType,
        entry.provider,
        entry.identifier,
        entry.careersUrl,
        entry.watchlistUrl,
        entry.sourceVersion,
        now,
        now,
      ),
      env.DB.prepare(
        "DELETE FROM employer_directory_sectors WHERE directory_key = ?",
      ).bind(entry.key),
      ...entry.sectors.map((sector) =>
        env.DB.prepare(
          `INSERT INTO employer_directory_sectors (directory_key, sector)
           VALUES (?, ?)`,
        ).bind(entry.key, sector),
      ),
    );
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('employer_directory_version', ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(version, now),
  );
  for (let start = 0; start < statements.length; start += 50) {
    await env.DB.batch(statements.slice(start, start + 50));
  }
}
