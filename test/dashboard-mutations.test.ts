import {
  applyD1Migrations,
  env,
  reset,
  type D1Migration,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CatalogMutationError,
  createCatalogSource,
  replaceTargetLocations,
  setCatalogSourceArchived,
  updateCatalogSource,
  validateCatalogSource,
  validatePublicHttpsUrl,
} from "../src/dashboard/mutations";
import {
  csrfTokenForRequest,
  mutationRequestError,
} from "../src/dashboard/csrf";
import type { DashboardEnv } from "../src/dashboard/types";
import { COMPANIES, WATCHLIST_COMPANIES } from "../src/companies";
import { synchronizeCatalog, synchronizeWatchlist } from "../src/index";
import { ensureTargetLocations } from "../src/location-preferences";

const testEnv = env as Env & {
  TEST_MIGRATIONS: D1Migration[];
};

function jsonRequest(
  payload: Record<string, unknown>,
  url = "https://job-radar.test/dashboard/api/companies",
  method = "POST",
): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function companyPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "feed",
    displayName: "Example AI",
    provider: "greenhouse",
    identifier: "example-ai",
    careersUrl: "https://boards.greenhouse.io/example-ai",
    contact: {
      name: "Alex Recruiter",
      title: "Global Head of Talent Acquisition",
      email: "alex@example.ai",
      emailStatus: "user_verified",
    },
    alertExisting: false,
    ...overrides,
  };
}

beforeEach(async () => {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("catalog migration", () => {
  it("creates editable catalog, audit, secondary contact, and suppression tables", async () => {
    const tables = await testEnv.DB.prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name IN (
         'catalog_audit_log', 'secondary_contacts', 'job_suppressions'
       )
       ORDER BY name`,
    ).all<{ name: string }>();
    expect(tables.results.map((row) => row.name)).toEqual([
      "catalog_audit_log",
      "job_suppressions",
      "secondary_contacts",
    ]);
  });

  it("repairs empty target locations even when the seed marker already exists", async () => {
    await testEnv.DB.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('target_locations_seeded_v1', '1', 1)`,
    ).run();

    const locations = await ensureTargetLocations(testEnv, 1000);

    expect(locations.map((location) => location.kind)).toEqual(["london"]);
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM target_locations",
      )
        .bind()
        .first<number>("count"),
    ).toBe(1);
  });
});

describe("catalog ownership", () => {
  it("never overwrites dashboard-managed feed or watchlist edits during seed sync", async () => {
    const feed = COMPANIES[0];
    const watch = WATCHLIST_COMPANIES[0];
    expect(feed).toBeDefined();
    expect(watch).toBeDefined();
    if (!feed || !watch) return;

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        `INSERT INTO companies (
           name, display_name, provider, identifier, enabled, next_check_at,
           source_origin, dashboard_managed, revision, created_at, updated_at
         ) VALUES (?, 'Dashboard Feed Name', 'greenhouse', 'dashboard-feed',
                   1, 0, 'seed', 1, 7, 1, 1)`,
      ).bind(feed.name),
      testEnv.DB.prepare(
        `INSERT INTO watchlist_pages (
           name, display_name, url, enabled, next_check_at, source_origin,
           dashboard_managed, revision, created_at, updated_at
         ) VALUES (?, 'Dashboard Watchlist Name',
                   'https://careers.example.com/jobs', 1, 0, 'seed', 1, 4, 1, 1)`,
      ).bind(watch.name),
    ]);

    await synchronizeCatalog(testEnv as never, 1000);
    await synchronizeWatchlist(testEnv as never, 1000);

    const preservedFeed = await testEnv.DB.prepare(
      `SELECT display_name, provider, identifier, revision, dashboard_managed
       FROM companies WHERE name = ?`,
    )
      .bind(feed.name)
      .first<Record<string, unknown>>();
    const preservedWatch = await testEnv.DB.prepare(
      `SELECT display_name, url, revision, dashboard_managed
       FROM watchlist_pages WHERE name = ?`,
    )
      .bind(watch.name)
      .first<Record<string, unknown>>();

    expect(preservedFeed).toMatchObject({
      display_name: "Dashboard Feed Name",
      provider: "greenhouse",
      identifier: "dashboard-feed",
      revision: 7,
      dashboard_managed: 1,
    });
    expect(preservedWatch).toMatchObject({
      display_name: "Dashboard Watchlist Name",
      url: "https://careers.example.com/jobs",
      revision: 4,
      dashboard_managed: 1,
    });
  });
});

describe("catalog input security", () => {
  it("accepts public HTTPS URLs and rejects private or non-HTTPS destinations", () => {
    expect(validatePublicHttpsUrl("https://jobs.example.com")).toBe(
      "https://jobs.example.com/",
    );
    expect(() => validatePublicHttpsUrl("http://jobs.example.com")).toThrow(
      CatalogMutationError,
    );
    expect(() => validatePublicHttpsUrl("https://127.0.0.1/jobs")).toThrow(
      CatalogMutationError,
    );
    expect(() => validatePublicHttpsUrl("https://localhost/jobs")).toThrow(
      CatalogMutationError,
    );
  });

  it("requires exact same-origin JSON and matching CSRF values", () => {
    const request = new Request(
      "https://job-radar.test/dashboard/api/companies",
      {
        method: "POST",
        headers: {
          origin: "https://job-radar.test",
          "content-type": "application/json",
          "x-csrf-token": "a".repeat(43),
          cookie: `__Host-job-radar-csrf=${"a".repeat(43)}`,
          "sec-fetch-site": "same-origin",
        },
        body: "{}",
      },
    );
    expect(mutationRequestError(request)).toBeNull();

    const crossSite = new Request(request, {
      headers: {
        ...Object.fromEntries(request.headers),
        origin: "https://attacker.example",
      },
    });
    expect(mutationRequestError(crossSite)).toMatch(/origin/);
  });

  it("reuses a valid CSRF cookie so multiple dashboard tabs stay compatible", () => {
    const token = "b".repeat(43);
    const request = new Request("https://job-radar.test/dashboard", {
      headers: { cookie: `__Host-job-radar-csrf=${token}` },
    });
    expect(csrfTokenForRequest(request)).toBe(token);
    expect(
      csrfTokenForRequest(
        new Request("https://job-radar.test/dashboard", {
          headers: { cookie: "__Host-job-radar-csrf=invalid" },
        }),
      ),
    ).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("rejects a public watchlist URL that redirects to a private host", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1/private" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      validateCatalogSource(
        jsonRequest({
          kind: "watchlist",
          displayName: "Redirect Test",
          watchlistUrl: "https://careers.example.com/jobs",
          contact: {},
        }),
        testEnv as unknown as DashboardEnv,
      ),
    ).rejects.toBeInstanceOf(CatalogMutationError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("editable catalog writes", () => {
  it("validates a feed, creates it transactionally, and suppresses existing matches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          jobs: [
            {
              id: 42,
              title: "Head of Talent Acquisition",
              absolute_url: "https://jobs.example.ai/42",
              location: { name: "London, United Kingdom" },
            },
          ],
        }),
      ),
    );

    const result = await createCatalogSource(
      jsonRequest(companyPayload()),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
    );
    const key = String(result.key);

    const company = await testEnv.DB.prepare(
      `SELECT display_name, dashboard_managed, revision, contact_email_status
       FROM companies WHERE name = ?`,
    )
      .bind(key)
      .first<Record<string, unknown>>();
    expect(company).toMatchObject({
      display_name: "Example AI",
      dashboard_managed: 1,
      revision: 1,
      contact_email_status: "user_verified",
    });
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM job_suppressions WHERE company = ?",
      )
        .bind(key)
        .first<number>("count"),
    ).toBe(1);
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM catalog_audit_log WHERE entity_key = ?",
      )
        .bind(key)
        .first<number>("count"),
    ).toBe(1);
  });

  it("preserves history when archiving and restores monitoring with a revision check", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ jobs: [] })),
    );
    const created = await createCatalogSource(
      jsonRequest(companyPayload()),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
    );
    const key = String(created.key);

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        `INSERT INTO alert_outbox (
           company, job_id, title, url, status, next_attempt_at,
           created_at, updated_at
         ) VALUES (?, 'job-1', 'Head of Talent Acquisition',
                   'https://jobs.example.ai/1', 'pending', 0, 1, 1)`,
      ).bind(key),
      testEnv.DB.prepare(
        `INSERT INTO coverage_incidents (
           source_type, source_name, status, reason, baseline_count,
           observed_count, consecutive_count, first_detected_at,
           last_detected_at
         ) VALUES ('company', ?, 'open', 'test', 10, 0, 3, 1, 1)`,
      ).bind(key),
    ]);

    await setCatalogSourceArchived(
      jsonRequest({ revision: 1 }),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
      key,
      true,
    );
    expect(
      await testEnv.DB.prepare(
        "SELECT enabled FROM companies WHERE name = ?",
      )
        .bind(key)
        .first<number>("enabled"),
    ).toBe(0);
    expect(
      await testEnv.DB.prepare(
        "SELECT status FROM alert_outbox WHERE company = ?",
      )
        .bind(key)
        .first<string>("status"),
    ).toBe("cancelled");
    expect(
      await testEnv.DB.prepare(
        "SELECT status FROM coverage_incidents WHERE source_name = ?",
      )
        .bind(key)
        .first<string>("status"),
    ).toBe("resolved");

    await setCatalogSourceArchived(
      jsonRequest({ revision: 2 }),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
      key,
      false,
    );
    const restored = await testEnv.DB.prepare(
      "SELECT enabled, archived_at, revision FROM companies WHERE name = ?",
    )
      .bind(key)
      .first<Record<string, unknown>>();
    expect(restored).toMatchObject({
      enabled: 1,
      archived_at: null,
      revision: 3,
    });
  });

  it("rejects stale saves and refuses to relabel a changed address as provider verified", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ jobs: [] })),
    );
    const created = await createCatalogSource(
      jsonRequest(companyPayload()),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
    );
    const key = String(created.key);

    await expect(
      updateCatalogSource(
        jsonRequest(
          companyPayload({
            revision: 1,
            contact: {
              name: "Alex Recruiter",
              title: "Global Head of Talent Acquisition",
              email: "changed@example.ai",
              emailStatus: "valid",
            },
          }),
          `https://job-radar.test/dashboard/api/companies/${encodeURIComponent(key)}`,
          "PUT",
        ),
        testEnv as unknown as DashboardEnv,
        "admin@example.com",
        key,
      ),
    ).rejects.toMatchObject({ status: 400 });

    await updateCatalogSource(
      jsonRequest(
        companyPayload({ revision: 1, displayName: "Example AI Updated" }),
        `https://job-radar.test/dashboard/api/companies/${encodeURIComponent(key)}`,
        "PUT",
      ),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
      key,
    );
    await expect(
      updateCatalogSource(
        jsonRequest(
          companyPayload({ revision: 1 }),
          `https://job-radar.test/dashboard/api/companies/${encodeURIComponent(key)}`,
          "PUT",
        ),
        testEnv as unknown as DashboardEnv,
        "admin@example.com",
        key,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("resets source-specific health state when an ATS feed changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ jobs: [] })),
    );
    const created = await createCatalogSource(
      jsonRequest(companyPayload()),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
    );
    const key = String(created.key);
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        `UPDATE companies
         SET last_checked_at = 10, last_success_at = 10,
             last_error = 'old source failed', consecutive_failures = 4,
             coverage_baseline_count = 25, coverage_suspicious_count = 3,
             next_check_at = 9999999999999
         WHERE name = ?`,
      ).bind(key),
      testEnv.DB.prepare(
        `INSERT INTO coverage_incidents (
           source_type, source_name, status, reason, baseline_count,
           observed_count, consecutive_count, first_detected_at,
           last_detected_at
         ) VALUES ('company', ?, 'open', 'old source', 25, 0, 3, 1, 1)`,
      ).bind(key),
    ]);

    await updateCatalogSource(
      jsonRequest(
        companyPayload({
          revision: 1,
          identifier: "example-ai-replacement",
        }),
        `https://job-radar.test/dashboard/api/companies/${encodeURIComponent(key)}`,
        "PUT",
      ),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
      key,
    );

    const resetState = await testEnv.DB.prepare(
      `SELECT last_checked_at, last_success_at, last_error,
              consecutive_failures, coverage_baseline_count,
              coverage_suspicious_count, next_check_at, revision
       FROM companies WHERE name = ?`,
    )
      .bind(key)
      .first<Record<string, unknown>>();
    expect(resetState).toMatchObject({
      last_checked_at: null,
      last_success_at: null,
      last_error: null,
      consecutive_failures: 0,
      coverage_baseline_count: null,
      coverage_suspicious_count: 0,
      revision: 2,
    });
    expect(Number(resetState?.next_check_at)).toBeLessThan(9999999999999);
    expect(
      await testEnv.DB.prepare(
        "SELECT status FROM coverage_incidents WHERE source_name = ?",
      )
        .bind(key)
        .first<string>("status"),
    ).toBe("resolved");
  });

  it("replaces obsolete baseline suppressions when a feed source changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          jobs: [
            {
              id: 42,
              title: "Head of Talent Acquisition",
              absolute_url: "https://jobs.example.ai/42",
              location: { name: "London, United Kingdom" },
            },
          ],
        }),
      ),
    );
    const created = await createCatalogSource(
      jsonRequest(companyPayload()),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
    );
    const key = String(created.key);
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM job_suppressions WHERE company = ?",
      )
        .bind(key)
        .first<number>("count"),
    ).toBe(1);

    await updateCatalogSource(
      jsonRequest(
        companyPayload({
          revision: 1,
          identifier: "example-ai-replacement",
          alertExisting: true,
        }),
        `https://job-radar.test/dashboard/api/companies/${encodeURIComponent(key)}`,
        "PUT",
      ),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
      key,
    );

    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM job_suppressions WHERE company = ?",
      )
        .bind(key)
        .first<number>("count"),
    ).toBe(0);
  });

  it("replaces target locations with validated dashboard preferences", async () => {
    const result = await replaceTargetLocations(
      jsonRequest(
        {
          locations: [
            { kind: "london", label: "London", matchValue: null },
            {
              kind: "custom",
              label: "Toronto",
              matchValue: "Toronto, Canada",
            },
          ],
        },
        "https://job-radar.test/dashboard/api/settings/locations",
        "PUT",
      ),
      testEnv as unknown as DashboardEnv,
      "admin@example.com",
    );

    expect(result.locations).toEqual([
      { kind: "london", label: "London", matchValue: null },
      { kind: "custom", label: "Toronto", matchValue: "Toronto, Canada" },
    ]);
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM target_locations",
      )
        .bind()
        .first<number>("count"),
    ).toBe(2);
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM catalog_audit_log WHERE action = 'replace_target_locations'",
      )
        .bind()
        .first<number>("count"),
    ).toBe(1);
  });

  it("rejects an empty target location list", async () => {
    await expect(
      replaceTargetLocations(
        jsonRequest(
          { locations: [] },
          "https://job-radar.test/dashboard/api/settings/locations",
          "PUT",
        ),
        testEnv as unknown as DashboardEnv,
        "admin@example.com",
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
