// Cloudflare Access authentication for the dashboard.
//
// The dashboard sits behind a Cloudflare Access self-hosted application that
// only admits a single Google identity. Access authenticates at the edge, but
// this module independently verifies the signed Access JWT inside the Worker so
// that a misconfiguration (routes exposed without Access in front) still fails
// closed instead of leaking personal contact data.
//
// Verification checks, for the `Cf-Access-Jwt-Assertion` header:
//   1. RS256 signature against the team's Access public keys (JWKS).
//   2. `aud` contains the configured Access application AUD.
//   3. `iss` matches the team domain.
//   4. `exp` / `nbf` are within tolerance.
//   5. `email` equals the single allowed address.
//
// No secret values are involved: the team domain, AUD, and allowed email are
// non-secret configuration, and the JWKS is fetched from Access's public
// endpoint.

export interface DashboardAuthConfig {
  // e.g. "https://myteam.cloudflareaccess.com" (no trailing slash)
  readonly teamDomain: string;
  // The Access application AUD tag.
  readonly aud: string;
  // The single email permitted to use the dashboard.
  readonly allowedEmail: string;
}

export interface AuthResult {
  readonly ok: boolean;
  readonly email?: string;
  readonly reason?: string;
}

interface AccessJwtPayload {
  aud?: string | string[];
  iss?: string;
  email?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
}

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

// Small in-process JWKS cache. Access rotates keys infrequently; a short TTL
// keeps verification fast without pinning a stale key set.
const JWKS_TTL_MS = 60 * 60_000;
const CLOCK_TOLERANCE_S = 60;

let jwksCache: {
  teamDomain: string;
  fetchedAt: number;
  keys: Map<string, CryptoKey>;
} | null = null;

function base64UrlToUint8Array(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const withPad = padded + "=".repeat((4 - (padded.length % 4)) % 4);
  const binary = atob(withPad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlDecodeToString(value: string): string {
  return new TextDecoder().decode(base64UrlToUint8Array(value));
}

async function importRsaKey(jwk: Jwk): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

async function loadJwks(
  teamDomain: string,
  now: number,
  forceRefresh = false,
): Promise<Map<string, CryptoKey>> {
  if (
    !forceRefresh &&
    jwksCache &&
    jwksCache.teamDomain === teamDomain &&
    now - jwksCache.fetchedAt < JWKS_TTL_MS
  ) {
    return jwksCache.keys;
  }
  const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) {
    throw new Error(`jwks fetch failed: ${response.status}`);
  }
  const body = (await response.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (jwk.kty === "RSA" && jwk.kid) {
      keys.set(jwk.kid, await importRsaKey(jwk));
    }
  }
  jwksCache = { teamDomain, fetchedAt: now, keys };
  return keys;
}

function audienceMatches(aud: string | string[] | undefined, want: string): boolean {
  if (Array.isArray(aud)) {
    return aud.includes(want);
  }
  return aud === want;
}

/**
 * Verify a Cloudflare Access JWT from the request. Returns an AuthResult; the
 * caller must reject with 403 unless `ok` is true. Never throws for an ordinary
 * invalid token — only rejects.
 */
export async function verifyAccessRequest(
  request: Request,
  config: DashboardAuthConfig,
  now: number = Date.now(),
): Promise<AuthResult> {
  if (!config.teamDomain || !config.aud || !config.allowedEmail) {
    return { ok: false, reason: "dashboard auth not configured" };
  }
  const token =
    request.headers.get("Cf-Access-Jwt-Assertion") ??
    request.headers.get("cf-access-jwt-assertion");
  if (!token) {
    return { ok: false, reason: "missing access token" };
  }
  const parts = token.split(".");
  const [headerB64, payloadB64, signatureB64] = parts;
  if (parts.length !== 3 || !headerB64 || !payloadB64 || !signatureB64) {
    return { ok: false, reason: "malformed token" };
  }

  let header: { alg?: string; kid?: string };
  let payload: AccessJwtPayload;
  try {
    header = JSON.parse(base64UrlDecodeToString(headerB64));
    payload = JSON.parse(base64UrlDecodeToString(payloadB64));
  } catch {
    return { ok: false, reason: "unparseable token" };
  }

  if (header.alg !== "RS256" || !header.kid) {
    return { ok: false, reason: "unsupported token algorithm" };
  }

  let keys: Map<string, CryptoKey>;
  try {
    keys = await loadJwks(config.teamDomain, now);
  } catch {
    return { ok: false, reason: "unable to load access keys" };
  }
  let key = keys.get(header.kid);
  if (!key) {
    try {
      keys = await loadJwks(config.teamDomain, now, true);
      key = keys.get(header.kid);
    } catch {
      return { ok: false, reason: "unable to refresh access keys" };
    }
  }
  if (!key) {
    return { ok: false, reason: "unknown signing key" };
  }

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlToUint8Array(signatureB64);
  const valid = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    signature,
    signingInput,
  );
  if (!valid) {
    return { ok: false, reason: "invalid signature" };
  }

  const nowS = Math.floor(now / 1000);
  if (typeof payload.exp !== "number") {
    return { ok: false, reason: "missing token expiry" };
  }
  if (payload.exp + CLOCK_TOLERANCE_S < nowS) {
    return { ok: false, reason: "token expired" };
  }
  if (typeof payload.nbf === "number" && payload.nbf - CLOCK_TOLERANCE_S > nowS) {
    return { ok: false, reason: "token not yet valid" };
  }
  if (!audienceMatches(payload.aud, config.aud)) {
    return { ok: false, reason: "audience mismatch" };
  }
  if (payload.iss !== config.teamDomain) {
    return { ok: false, reason: "issuer mismatch" };
  }
  const email = (payload.email ?? "").toLowerCase();
  if (!email || email !== config.allowedEmail.toLowerCase()) {
    return { ok: false, reason: "email not allowed" };
  }

  return { ok: true, email };
}

/** Reset the JWKS cache. Test-only. */
export function resetJwksCacheForTests(): void {
  jwksCache = null;
}
