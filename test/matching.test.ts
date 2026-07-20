import { describe, expect, it } from "vitest";

import {
  COMPANIES,
  PENDING_COMPANIES,
  WATCHLIST_COMPANIES,
} from "../src/companies";
import {
  CAREER_PAGE_CHANGE_TELEGRAM_MODE,
  DAILY_COVERAGE_TELEGRAM_MODE,
  FEED_HEALTH_TELEGRAM_MODE,
  WATCHLIST_FAILURE_RETRY_MS,
  WATCHLIST_INTERVAL_MS,
  formatFailureGroupLines,
  normalizeCareerPage,
  staggerCompanies,
  staggerOffset,
} from "../src/index";
import { locationMatches, titleMatches } from "../src/matching";
import type { TargetLocation } from "../src/location-preferences";

describe("titleMatches", () => {
  it("matches recruiting leadership titles", () => {
    expect(titleMatches("Senior Director, Talent Acquisition")).toBe(true);
    expect(titleMatches("Chief Talent Officer")).toBe(true);
    expect(titleMatches("Senior Recruiting Manager")).toBe(true);
    expect(titleMatches("Senior Manager, Recruiting - EMEA")).toBe(true);
  });

  it("rejects unrelated and excluded titles", () => {
    expect(titleMatches("Senior Software Engineer")).toBe(false);
    expect(titleMatches("Junior Head of Talent")).toBe(false);
    expect(titleMatches("Recruiting Manager")).toBe(false);
  });
});

describe("locationMatches", () => {
  const londonOnly: TargetLocation[] = [
    { kind: "london", label: "London", matchValue: null },
  ];

  it("accepts London, broad London-compatible postings, and global roles", () => {
    expect(locationMatches("London, United Kingdom")).toBe(true);
    expect(locationMatches("Remote - EMEA")).toBe(true);
    expect(locationMatches("Worldwide Remote")).toBe(true);
  });

  it("accepts configured New York City and explicitly US-remote jobs", () => {
    const targets: TargetLocation[] = [
      { kind: "new_york_city", label: "New York City", matchValue: null },
      { kind: "remote_us", label: "Remote - United States", matchValue: null },
    ];
    expect(locationMatches("New York City", targets)).toBe(true);
    expect(locationMatches("New York, NY", targets)).toBe(true);
    expect(locationMatches("NYC", targets)).toBe(true);
    expect(locationMatches("Remote - US only", targets)).toBe(true);
    expect(locationMatches("United States - Remote", targets)).toBe(true);
    expect(locationMatches("Remote, USA", targets)).toBe(true);
    expect(locationMatches("Remote - NY only", targets)).toBe(true);
    expect(locationMatches("San Francisco, CA - New York, NY", targets)).toBe(true);
  });

  it("uses the persisted target list rather than a date switch", () => {
    expect(locationMatches("New York City", londonOnly)).toBe(false);
    expect(locationMatches("Remote - US only", londonOnly)).toBe(false);
  });

  it("rejects explicitly incompatible locations", () => {
    expect(locationMatches("United States")).toBe(false);
    expect(locationMatches("Toronto, Canada")).toBe(false);
    expect(locationMatches("Paris, France", londonOnly)).toBe(false);
    expect(locationMatches("Remote - APAC")).toBe(false);
    expect(locationMatches("Mountain View, California (HQ)")).toBe(false);
    expect(locationMatches("Remote - Texas")).toBe(false);
    expect(locationMatches("Mountain View, CA")).toBe(false);
    expect(locationMatches("Albany, NY")).toBe(false);
    expect(locationMatches("New York State")).toBe(false);
  });

  it("keeps missing and ambiguous locations to avoid false negatives", () => {
    expect(locationMatches()).toBe(true);
    expect(locationMatches("Remote")).toBe(true);
    expect(locationMatches("Flexible location")).toBe(true);
  });

  it("matches custom locations as literal text, not regular expressions", () => {
    const custom: TargetLocation[] = [
      { kind: "custom", label: "Paris", matchValue: "Paris" },
    ];
    expect(locationMatches("Paris, France", custom)).toBe(true);
    expect(locationMatches("London, UK", custom)).toBe(false);
  });
});

describe("feed-health notifications", () => {
  it("routes operational events to the Codex monitor instead of Telegram", () => {
    expect(FEED_HEALTH_TELEGRAM_MODE).toBe("codex-monitor-only");
    expect(CAREER_PAGE_CHANGE_TELEGRAM_MODE).toBe("codex-monitor-only");
    expect(DAILY_COVERAGE_TELEGRAM_MODE).toBe("codex-monitor-only");
    expect(
      formatFailureGroupLines([
        {
          provider: "workday",
          last_error: "Workday is undergoing maintenance",
          count: 7,
        },
        {
          provider: "smartrecruiters",
          last_error: "HTTP 503",
          count: 2,
        },
      ]),
    ).toEqual([
      "Failure groups:",
      "• workday (7): Workday is undergoing maintenance",
      "• smartrecruiters (2): HTTP 503",
    ]);
  });

  it("omits failure-group detail when all feeds are healthy", () => {
    expect(formatFailureGroupLines([])).toEqual([]);
  });
});

describe("scheduling helpers", () => {
  it("stagger watchlist pages hourly", () => {
    expect(WATCHLIST_INTERVAL_MS).toBe(60 * 60 * 1000);
    expect(WATCHLIST_FAILURE_RETRY_MS).toBe(60 * 60 * 1000);
  });

  it("normalizes volatile hosted-career markers without removing stable text", () => {
    const normalized = normalizeCareerPage(`
      <main>Senior Talent Acquisition Director</main>
      request marker 0123456789abcdef0123456789abcdef
    `, "https://careers.example.com/jobs");
    expect(normalized).toContain("Senior Talent Acquisition Director");
    expect(normalized).toContain("request marker");
    expect(normalized).not.toContain(
      "0123456789abcdef0123456789abcdef",
    );
  });

  it("stagger offsets are deterministic", () => {
    expect(staggerOffset(0, 4)).toBe(0);
    expect(staggerOffset(4, 4)).toBe(60_000);
    expect(staggerCompanies(COMPANIES.slice(0, 4))).toHaveLength(4);
  });
});

describe("starter company catalog", () => {
  it("contains unique active and watchlist names", () => {
    const activeNames = COMPANIES.map((company) => company.name);
    const watchlistNames = WATCHLIST_COMPANIES.map((company) => company.name);
    expect(new Set(activeNames).size).toBe(activeNames.length);
    expect(new Set(watchlistNames).size).toBe(watchlistNames.length);
    expect(PENDING_COMPANIES).toHaveLength(0);
  });

  it("ships no real contact data", () => {
    const all = [...COMPANIES, ...WATCHLIST_COMPANIES];
    expect(all.some((company) => company.contactName)).toBe(false);
    expect(all.some((company) => company.contactTitle)).toBe(false);
    expect(all.some((company) => company.contactEmail)).toBe(false);
    expect(all.some((company) => company.contactEmailStatus)).toBe(false);
  });

  it("retains the verified CuspAI Ashby source", () => {
    expect(COMPANIES.find((company) => company.name === "CuspAI")).toMatchObject({
      provider: "ashby",
      identifier: "cuspai",
    });
  });
});
