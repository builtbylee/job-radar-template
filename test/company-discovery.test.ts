import {
  applyD1Migrations,
  env,
  reset,
  type D1Migration,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  autocompleteCompanies,
  getCompanyDiscoveryCandidates,
  searchCompaniesBySector,
  selectCompanyDiscoveryResult,
  type CompanyDiscoveryEnv,
} from "../src/company-discovery";
import { synchronizeEmployerDirectory } from "../src/employer-directory";
import { getEmployerAutocomplete } from "../src/dashboard/queries";

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

function discoveryEnv(overrides: Partial<CompanyDiscoveryEnv> = {}): CompanyDiscoveryEnv {
  return {
    DB: testEnv.DB,
    PDL_API_KEY: "test-provider-key",
    COMPANY_DISCOVERY_RESULT_LIMIT: "10",
    COMPANY_DISCOVERY_DAILY_LIMIT: "20",
    ...overrides,
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(async () => {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  await synchronizeEmployerDirectory({ DB: testEnv.DB }, 1_000);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("company discovery", () => {
  it("autocompletes the maintained directory without an external provider", async () => {
    const rows = await getEmployerAutocomplete(testEnv, "Mon");

    expect(rows.some((row) => row.displayName === "Monzo")).toBe(true);
    expect(await autocompleteCompanies({ DB: testEnv.DB }, "Monzo")).toEqual({
      configured: false,
      query: "Monzo",
      rows: [],
      cached: false,
    });
  });

  it("normalizes and caches provider autocomplete results", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      status: 200,
      data: [{
        name: "Example Labs",
        count: 321,
        meta: {
          id: "example_company_1",
          display_name: "Example Labs",
          website: "example.com",
          industry: "Software Development",
          location_name: "London, United Kingdom",
        },
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await autocompleteCompanies(discoveryEnv(), "Exam");
    const second = await autocompleteCompanies(discoveryEnv(), "Exam");

    expect(first.rows[0]).toMatchObject({
      displayName: "Example Labs",
      website: "example.com",
      source: "pdl",
    });
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires explicit credit confirmation and caches a sector search", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      status: 200,
      total: 1,
      data: [{
        id: "fintech_1",
        display_name: "Northstar Payments",
        website: "northstar.example",
        industry_v2: "Financial Services",
        location: { name: "London, United Kingdom" },
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      searchCompaniesBySector(discoveryEnv(), "Financial services", 5),
    ).rejects.toMatchObject({ status: 400 });

    const first = await searchCompaniesBySector(
      discoveryEnv(),
      "Financial services",
      10,
    );
    const second = await searchCompaniesBySector(
      discoveryEnv(),
      "Financial services",
      10,
    );

    expect(first.creditsUsed).toBe(1);
    expect(first.cached).toBe(false);
    expect(second.creditsUsed).toBe(0);
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a sector search that exceeds the configured daily cap", async () => {
    await expect(searchCompaniesBySector(
      discoveryEnv({ COMPANY_DISCOVERY_DAILY_LIMIT: "5" }),
      "Financial services",
      10,
    )).rejects.toMatchObject({ status: 429 });
  });

  it("saves an unknown provider result as an inactive feed candidate", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({
      status: 200,
      data: [{
        name: "Unconfigured AI",
        count: 8,
        meta: {
          id: "unconfigured_ai_1",
          display_name: "Unconfigured AI",
          website: "unconfigured.ai",
          industry: "Artificial Intelligence",
        },
      }],
    })));
    const result = await autocompleteCompanies(discoveryEnv(), "Unconfigured");

    const selected = await selectCompanyDiscoveryResult(
      discoveryEnv(),
      "owner@example.com",
      result.rows[0]?.cacheKey,
      result.rows[0]?.providerCompanyId,
    );

    expect(selected).toMatchObject({ kind: "candidate" });
    expect(await getCompanyDiscoveryCandidates(discoveryEnv())).toMatchObject([
      { displayName: "Unconfigured AI", monitoring: false },
    ]);
  });
});
