import { describe, expect, it } from "vitest";

import { isDashboardApiPath } from "../src/dashboard/api";
import { isDashboardPath } from "../src/dashboard/handler";

describe("dashboard Access boundary", () => {
  it("contains every page and API route beneath the protected dashboard path", () => {
    expect(isDashboardPath("/dashboard")).toBe(true);
    expect(isDashboardPath("/dashboard/companies")).toBe(true);
    expect(isDashboardPath("/dashboard/api/overview")).toBe(true);
    expect(isDashboardApiPath("/dashboard/api/overview")).toBe(true);
  });

  it("leaves health and the separate API prefix outside the dashboard", () => {
    expect(isDashboardPath("/health")).toBe(false);
    expect(isDashboardPath("/api/dashboard/overview")).toBe(false);
    expect(isDashboardApiPath("/api/dashboard/overview")).toBe(false);
    expect(isDashboardPath("/dashboarding")).toBe(false);
  });
});
