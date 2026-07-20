export const LOCATION_KINDS = [
  "london",
  "new_york_city",
  "remote_us",
  "custom",
] as const;

export type LocationKind = (typeof LOCATION_KINDS)[number];

export interface TargetLocation {
  id?: number;
  kind: LocationKind;
  label: string;
  matchValue: string | null;
}

export interface LocationDatabaseEnv {
  readonly DB: D1Database;
}

export const DEFAULT_TARGET_LOCATIONS: readonly TargetLocation[] = [
  { kind: "london", label: "London", matchValue: null },
];

const LOCATION_SEED_KEY = "target_locations_seeded_v1";
const MAX_TARGET_LOCATIONS = 25;
const GLOBAL_PATTERNS = [/\bglobal\b/i, /\bworldwide\b/i] as const;
const AMBIGUOUS_PATTERNS = [
  /^remote$/i,
  /\bflexible location\b/i,
  /\blocation flexible\b/i,
] as const;
const LONDON_PATTERNS = [
  /\blondon\b/i,
  /\bunited kingdom\b/i,
  /\bu\.?k\.?\b/i,
  /\bengland\b/i,
  /\bemea\b/i,
  /\beurope(?:an)?\b/i,
] as const;
const NEW_YORK_CITY_PATTERNS = [
  /\bnew york city\b/i,
  /\bnew york,\s*ny\b/i,
  /\bnyc\b/i,
] as const;
const REMOTE_US_PATTERNS = [
  /\bremote\b[\s\S]*\b(?:united states(?: of america)?|u\.?s\.?(?:a\.?)?)\b/i,
  /\b(?:united states(?: of america)?|u\.?s\.?(?:a\.?)?)\b[\s\S]*\bremote\b/i,
  /\bremote\b[\s\S]*\bny\b/i,
] as const;

function cleanText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function validateTargetLocations(
  value: unknown,
): TargetLocation[] {
  if (!Array.isArray(value) || value.length < 1) {
    throw new Error("Add at least one target location");
  }
  if (value.length > MAX_TARGET_LOCATIONS) {
    throw new Error(`Use no more than ${MAX_TARGET_LOCATIONS} target locations`);
  }

  const seen = new Set<string>();
  return value.map((entry) => {
    if (!entry || typeof entry !== "object") {
      throw new Error("Each target location must be an object");
    }
    const row = entry as Record<string, unknown>;
    if (
      typeof row.kind !== "string" ||
      !LOCATION_KINDS.includes(row.kind as LocationKind)
    ) {
      throw new Error("Target location type is not supported");
    }
    if (typeof row.label !== "string") {
      throw new Error("Target location label is required");
    }
    const label = cleanText(row.label);
    if (label.length < 2 || label.length > 80) {
      throw new Error("Target location labels must be 2–80 characters");
    }
    const kind = row.kind as LocationKind;
    const rawMatchValue =
      typeof row.matchValue === "string" ? cleanText(row.matchValue) : "";
    if (kind === "custom" && (rawMatchValue.length < 2 || rawMatchValue.length > 80)) {
      throw new Error("Custom locations need a 2–80 character match value");
    }
    const key = `${kind}:${kind === "custom" ? rawMatchValue : label}`.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`Duplicate target location: ${label}`);
    }
    seen.add(key);
    return {
      kind,
      label,
      matchValue: kind === "custom" ? rawMatchValue : null,
    };
  });
}

export function locationMatches(
  location?: string,
  targets: readonly TargetLocation[] = DEFAULT_TARGET_LOCATIONS,
): boolean {
  const normalized = location?.trim();
  if (!normalized) return true;
  if (GLOBAL_PATTERNS.some((pattern) => pattern.test(normalized))) return true;
  if (AMBIGUOUS_PATTERNS.some((pattern) => pattern.test(normalized))) return true;

  return targets.some((target) => {
    if (target.kind === "london") {
      return LONDON_PATTERNS.some((pattern) => pattern.test(normalized));
    }
    if (target.kind === "new_york_city") {
      return NEW_YORK_CITY_PATTERNS.some((pattern) => pattern.test(normalized));
    }
    if (target.kind === "remote_us") {
      return REMOTE_US_PATTERNS.some((pattern) => pattern.test(normalized));
    }
    const value = target.matchValue?.trim();
    if (!value) return false;
    return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(value)}(?:$|[^\\p{L}\\p{N}])`, "iu")
      .test(normalized);
  });
}

export async function getTargetLocations(
  env: LocationDatabaseEnv,
): Promise<TargetLocation[]> {
  const rows = await env.DB.prepare(
    `SELECT id, kind, label, match_value
     FROM target_locations
     ORDER BY id`,
  ).all();
  const locations = (rows.results as Record<string, unknown>[]).map((row) => ({
    id: Number(row.id),
    kind: row.kind as LocationKind,
    label: String(row.label),
    matchValue: row.match_value === null ? null : String(row.match_value),
  }));
  return locations.length > 0
    ? locations
    : DEFAULT_TARGET_LOCATIONS.map((location) => ({ ...location }));
}

export async function ensureTargetLocations(
  env: LocationDatabaseEnv,
  now: number,
): Promise<TargetLocation[]> {
  const existingCount = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM target_locations",
  ).first<number>("count");
  const seeded = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = ?",
  )
    .bind(LOCATION_SEED_KEY)
    .first<{ value: string }>();
  if (!seeded || (existingCount ?? 0) === 0) {
    const statements = DEFAULT_TARGET_LOCATIONS.map((target) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO target_locations (
          kind, label, match_value, created_at, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        target.kind,
        target.label,
        target.matchValue,
        now,
        now,
        "system:default",
      ),
    );
    statements.push(
      env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, '1', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           updated_at = excluded.updated_at`,
      ).bind(LOCATION_SEED_KEY, now),
    );
    await env.DB.batch(statements);
  }
  return getTargetLocations(env);
}
