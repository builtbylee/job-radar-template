import {
  applyD1Migrations,
  env,
  reset,
  type D1Migration,
} from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import {
  EMPLOYER_DIRECTORY,
  synchronizeEmployerDirectory,
} from "../src/employer-directory";
import { getEmployerDirectory } from "../src/dashboard/queries";
import { addEmployerFromDirectory } from "../src/dashboard/mutations";
import { synchronizeCatalog, synchronizeWatchlist } from "../src/index";

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

beforeEach(async () => {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  await synchronizeEmployerDirectory(testEnv, 1_000);
});

describe("employer discovery directory", () => {
  it("keeps starter employers selectable instead of enabling all of them", async () => {
    const directoryModeEnv = {
      ...testEnv,
      DB: testEnv.DB,
      STARTER_CATALOG_MODE: "directory",
    };
    await synchronizeCatalog(directoryModeEnv as never, 2_000);
    await synchronizeWatchlist(directoryModeEnv as never, 2_000);
    expect(await testEnv.DB.prepare(
      "SELECT COUNT(*) FROM companies",
    ).first<number>("COUNT(*)")).toBe(0);
    expect(await testEnv.DB.prepare(
      "SELECT COUNT(*) FROM watchlist_pages",
    ).first<number>("COUNT(*)")).toBe(0);
  });

  it("provides a sector-filtered, source-backed directory", async () => {
    const data = await getEmployerDirectory(
      testEnv as never,
      "Financial services",
      "",
    );
    expect(data.sectors).toContain("Financial services");
    expect(data.rows.length).toBeGreaterThan(0);
    expect(
      data.rows.every((row) => row.sectors.includes("Financial services")),
    ).toBe(true);
  });

  it("adds a trusted directory source without an external validation request", async () => {
    const entry = EMPLOYER_DIRECTORY.find(
      (candidate) => candidate.sourceType === "company",
    );
    expect(entry).toBeDefined();
    if (!entry) return;

    const result = await addEmployerFromDirectory(
      testEnv as never,
      "owner@example.com",
      entry.key,
    );
    expect(result).toMatchObject({ ok: true, created: true });
    const row = await testEnv.DB.prepare(
      `SELECT display_name, provider, identifier, enabled
       FROM companies WHERE name = ?`,
    )
      .bind(String(result.key))
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      display_name: entry.displayName,
      provider: entry.provider,
      identifier: entry.identifier,
      enabled: 1,
    });
  });
});
