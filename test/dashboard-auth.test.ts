import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  verifyAccessRequest,
  resetJwksCacheForTests,
  type DashboardAuthConfig,
} from "../src/dashboard/auth";

const TEAM = "https://team.cloudflareaccess.com";
const AUD = "test-aud-tag";
const EMAIL = "admin@example.com";
const KID = "test-key-1";

const config: DashboardAuthConfig = {
  teamDomain: TEAM,
  aud: AUD,
  allowedEmail: EMAIL,
};

let keyPair: CryptoKeyPair;
let jwksBody: string;

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlJson(obj: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function makeToken(payload: Record<string, unknown>, kid = KID): Promise<string> {
  const header = { alg: "RS256", kid, typ: "JWT" };
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const sig = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    keyPair.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${b64url(new Uint8Array(sig))}`;
}

function request(token?: string): Request {
  const headers = new Headers();
  if (token) headers.set("Cf-Access-Jwt-Assertion", token);
  return new Request("https://w.dev/dashboard", { headers });
}

function nowS(): number {
  return Math.floor(Date.now() / 1000);
}

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
  jwksBody = JSON.stringify({ keys: [{ ...jwk, kid: KID, use: "sig", alg: "RS256" }] });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("/cdn-cgi/access/certs")) {
        return new Response(jwksBody, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }),
  );
});

afterEach(() => {
  resetJwksCacheForTests();
});

describe("verifyAccessRequest", () => {
  it("accepts a correctly signed token for the allowed identity", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: EMAIL, exp: nowS() + 600 });
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(true);
    expect(result.email).toBe(EMAIL);
  });

  it("accepts an array audience containing the app AUD", async () => {
    const token = await makeToken({ aud: [AUD, "other"], iss: TEAM, email: EMAIL, exp: nowS() + 600 });
    expect((await verifyAccessRequest(request(token), config)).ok).toBe(true);
  });

  it("rejects a missing token", async () => {
    const result = await verifyAccessRequest(request(), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/missing/);
  });

  it("rejects a malformed token", async () => {
    expect((await verifyAccessRequest(request("not.a.jwt.at.all"), config)).ok).toBe(false);
    expect((await verifyAccessRequest(request("onlyonesegment"), config)).ok).toBe(false);
  });

  it("rejects a tampered payload (signature mismatch)", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: EMAIL, exp: nowS() + 600 });
    const parts = token.split(".");
    const forged = b64urlJson({ aud: AUD, iss: TEAM, email: "attacker@evil.com", exp: nowS() + 600 });
    const tampered = `${parts[0]}.${forged}.${parts[2]}`;
    const result = await verifyAccessRequest(request(tampered), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/signature/);
  });

  it("rejects a wrong audience", async () => {
    const token = await makeToken({ aud: "wrong-aud", iss: TEAM, email: EMAIL, exp: nowS() + 600 });
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/audience/);
  });

  it("rejects a disallowed email even when signed and audience-valid", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: "someone-else@example.com", exp: nowS() + 600 });
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/email/);
  });

  it("rejects an expired token", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: EMAIL, exp: nowS() - 3600 });
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/expired/);
  });

  it("rejects a token without an expiry", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: EMAIL });
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/expiry/);
  });

  it("rejects a token without an issuer", async () => {
    const token = await makeToken({ aud: AUD, email: EMAIL, exp: nowS() + 600 });
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/issuer/);
  });

  it("rejects an unknown signing key id", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: EMAIL, exp: nowS() + 600 }, "unknown-kid");
    const result = await verifyAccessRequest(request(token), config);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/signing key/);
  });

  it("refreshes cached keys once when Access rotates to a new key id", async () => {
    const oldKid = "old-key";
    const oldJwks = JSON.stringify({
      keys: [
        {
          ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)),
          kid: oldKid,
          use: "sig",
          alg: "RS256",
        },
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(oldJwks, { status: 200 }))
      .mockResolvedValueOnce(new Response(jwksBody, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const token = await makeToken({
      aud: AUD,
      iss: TEAM,
      email: EMAIL,
      exp: nowS() + 600,
    });
    const result = await verifyAccessRequest(request(token), config);

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed when auth is not configured", async () => {
    const token = await makeToken({ aud: AUD, iss: TEAM, email: EMAIL, exp: nowS() + 600 });
    const result = await verifyAccessRequest(request(token), {
      teamDomain: "",
      aud: "",
      allowedEmail: "",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/not configured/);
  });
});
