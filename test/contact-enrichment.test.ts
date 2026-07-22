import {
  applyD1Migrations,
  env,
  reset,
  type D1Migration,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  acceptContactEnrichment,
  ContactEnrichmentError,
  enqueueContactEnrichment,
  enrichmentProviderAvailability,
  processContactEnrichmentJobs,
} from "../src/contact-enrichment";

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

function request(payload: Record<string, unknown>): Request {
  return new Request("https://job-radar.test/dashboard/api/companies/acme/enrichment", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function insertCompany(revision = 1, name = "acme"): Promise<void> {
  await testEnv.DB.prepare(
    `INSERT INTO companies (
       name, display_name, provider, identifier, enabled, next_check_at,
       contact_name, contact_title, company_domain, source_origin,
       dashboard_managed, revision, created_at, updated_at
     ) VALUES (
       ?, ?, 'greenhouse', ?, 1, 0,
       'Alex Recruiter', 'Global Head of Talent Acquisition', 'acme.example',
       'dashboard', 1, ?, 1, 1
     )`,
  ).bind(name, name === "acme" ? "Acme" : "Acme Two", name, revision).run();
}

beforeEach(async () => {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("contact enrichment controls", () => {
  it("exposes provider presence without exposing values", () => {
    const availability = enrichmentProviderAvailability({
      DB: testEnv.DB,
      HUNTER_API_KEY: "configured",
    });
    expect(availability.hunter).toBe(true);
    expect(availability.wiza).toBe(false);
    expect(Object.values(availability)).not.toContain("configured");
  });

  it("requires a configured provider and prevents duplicate active requests", async () => {
    await insertCompany();
    await expect(
      enqueueContactEnrichment(
        request({ provider: "hunter", contactId: null }),
        { DB: testEnv.DB },
        "acme",
      ),
    ).rejects.toBeInstanceOf(ContactEnrichmentError);

    const configured = { DB: testEnv.DB, HUNTER_API_KEY: "configured" };
    const created = await enqueueContactEnrichment(
      request({ provider: "hunter", contactId: null }),
      configured,
      "acme",
    );
    expect(created).toMatchObject({ ok: true, provider: "hunter", status: "queued" });
    await expect(
      enqueueContactEnrichment(
        request({ provider: "hunter", contactId: null }),
        configured,
        "acme",
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("quarantines a provider result until explicit acceptance", async () => {
    await insertCompany();
    const configured = {
      DB: testEnv.DB,
      HUNTER_API_KEY: "configured",
      CONTACT_ENRICHMENT_MAX_PER_INVOCATION: "1",
      CONTACT_ENRICHMENT_DAILY_LIMIT: "10",
    };
    const created = await enqueueContactEnrichment(
      request({ provider: "hunter", contactId: null }),
      configured,
      "acme",
    );
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            email: "alex@acme.example",
            score: 98,
            verification: { status: "valid" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ));

    expect(await processContactEnrichmentJobs(configured, Date.now())).toBe(1);
    const before = await testEnv.DB.prepare(
      "SELECT contact_email FROM companies WHERE name = 'acme'",
    ).first<string>("contact_email");
    expect(before).toBeNull();

    await acceptContactEnrichment(
      configured,
      Number(created.id),
      "owner@example.com",
    );
    const after = await testEnv.DB.prepare(
      `SELECT contact_email, contact_email_status
       FROM companies WHERE name = 'acme'`,
    ).first<Record<string, unknown>>();
    expect(after).toMatchObject({
      contact_email: "alex@acme.example",
      contact_email_status: "valid",
    });
  });

  it("does not promote an address without an explicit provider-valid status", async () => {
    await insertCompany();
    const configured = { DB: testEnv.DB, HUNTER_API_KEY: "configured" };
    const created = await enqueueContactEnrichment(
      request({ provider: "hunter", contactId: null }),
      configured,
      "acme",
    );
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            email: "alex@acme.example",
            score: 70,
            verification: { status: "invalid" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ));

    await processContactEnrichmentJobs(configured, Date.now());
    await acceptContactEnrichment(configured, Number(created.id), "owner@example.com");
    expect(await testEnv.DB.prepare(
      "SELECT contact_email_status FROM companies WHERE name = 'acme'",
    ).first<string>("contact_email_status")).toBe("unverified");
  });

  it("rejects a result when the contact changed after the request began", async () => {
    await insertCompany();
    const configured = { DB: testEnv.DB, HUNTER_API_KEY: "configured" };
    const created = await enqueueContactEnrichment(
      request({ provider: "hunter", contactId: null }),
      configured,
      "acme",
    );
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            email: "alex@acme.example",
            verification: { status: "valid" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ));

    await processContactEnrichmentJobs(configured, Date.now());
    await testEnv.DB.prepare(
      "UPDATE companies SET revision = revision + 1 WHERE name = 'acme'",
    ).run();
    await expect(
      acceptContactEnrichment(configured, Number(created.id), "owner@example.com"),
    ).rejects.toMatchObject({ status: 409 });
    expect(await testEnv.DB.prepare(
      "SELECT status FROM contact_enrichment_jobs WHERE id = ?",
    ).bind(Number(created.id)).first<string>("status")).toBe("complete");
  });

  it("does not submit more new lookups than the daily limit", async () => {
    await insertCompany();
    await insertCompany(1, "acme-two");
    const configured = {
      DB: testEnv.DB,
      HUNTER_API_KEY: "configured",
      CONTACT_ENRICHMENT_MAX_PER_INVOCATION: "2",
      CONTACT_ENRICHMENT_DAILY_LIMIT: "1",
    };
    await enqueueContactEnrichment(
      request({ provider: "hunter", contactId: null }),
      configured,
      "acme",
    );
    await enqueueContactEnrichment(
      request({ provider: "hunter", contactId: null }),
      configured,
      "acme-two",
    );
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            email: "alex@acme.example",
            verification: { status: "valid" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(await processContactEnrichmentJobs(configured, Date.now())).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await testEnv.DB.prepare(
      "SELECT COUNT(*) FROM contact_enrichment_jobs WHERE status = 'queued'",
    ).first<number>("COUNT(*)")).toBe(1);
  });

  it("accepts Lusha V3 nested contact data without treating it as verified", async () => {
    await insertCompany();
    const configured = { DB: testEnv.DB, LUSHA_API_KEY: "configured" };
    const created = await enqueueContactEnrichment(
      request({ provider: "lusha", contactId: null }),
      configured,
      "acme",
    );
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        JSON.stringify({
          results: [{
            data: {
              fullName: "Alex Recruiter",
              jobTitle: { title: "Global Head of Talent Acquisition" },
              emailAddresses: [{ emailAddress: "alex@acme.example", type: "work" }],
              linkedinUrl: "https://www.linkedin.com/in/alex-recruiter",
            },
          }],
          billing: { creditsCharged: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ));

    await processContactEnrichmentJobs(configured, Date.now());
    await acceptContactEnrichment(configured, Number(created.id), "owner@example.com");
    expect(await testEnv.DB.prepare(
      `SELECT contact_email, contact_email_status
       FROM companies WHERE name = 'acme'`,
    ).first<Record<string, unknown>>()).toMatchObject({
      contact_email: "alex@acme.example",
      contact_email_status: "unverified",
    });
  });
});
