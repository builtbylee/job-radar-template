import { describe, expect, it } from "vitest";

import { clampLimit, clampOffset, parseJobsQuery } from "../src/dashboard/queries";
import { esc, safeHref, extLink, emailBadge } from "../src/dashboard/render";
import { renderCompanies } from "../src/dashboard/render";
import { renderSettings } from "../src/dashboard/pages";
import type { CompanyListRow } from "../src/dashboard/queries";
import type { SettingsData } from "../src/dashboard/queries";

describe("pagination clamping", () => {
  it("clamps limit into [1,200] with a default", () => {
    expect(clampLimit(null)).toBe(50);
    expect(clampLimit("abc")).toBe(50);
    expect(clampLimit("0")).toBe(50);
    expect(clampLimit("-5")).toBe(50);
    expect(clampLimit("25")).toBe(25);
    expect(clampLimit("9999")).toBe(200);
  });
  it("clamps offset to >= 0", () => {
    expect(clampOffset(null)).toBe(0);
    expect(clampOffset("-1")).toBe(0);
    expect(clampOffset("bad")).toBe(0);
    expect(clampOffset("40")).toBe(40);
  });
});

describe("parseJobsQuery allowlisting", () => {
  it("only accepts known decision values", () => {
    expect(parseJobsQuery(new URLSearchParams("decision=alerted")).decision).toBe("alerted");
    expect(parseJobsQuery(new URLSearchParams("decision=alert_queued")).decision).toBe("alert_queued");
    // Unknown / injection attempts are dropped, never passed to SQL.
    expect(parseJobsQuery(new URLSearchParams("decision=DROP TABLE")).decision).toBeNull();
    expect(parseJobsQuery(new URLSearchParams("decision=' OR 1=1")).decision).toBeNull();
    expect(parseJobsQuery(new URLSearchParams("")).decision).toBeNull();
  });
  it("parses numeric bounds and clamps limit", () => {
    const q = parseJobsQuery(new URLSearchParams("from=100&to=200&limit=5000&offset=10"));
    expect(q.from).toBe(100);
    expect(q.to).toBe(200);
    expect(q.limit).toBe(200);
    expect(q.offset).toBe(10);
  });
});

describe("HTML escaping", () => {
  it("escapes angle brackets, quotes, and ampersands", () => {
    expect(esc(`<script>alert('x')&"`)).toBe(
      "&lt;script&gt;alert(&#39;x&#39;)&amp;&quot;",
    );
  });
  it("escapes a malicious company name in the companies table", () => {
    const rows: CompanyListRow[] = [
      {
        key: "malicious-key",
        name: `<img src=x onerror=alert(1)>`,
        displayName: `<img src=x onerror=alert(1)>`,
        kind: "feed",
        provider: "greenhouse",
        identifier: "x",
        url: null,
        careersUrl: null,
        enabled: true,
        lastSuccessAt: Date.now(),
        nextCheckAt: Date.now(),
        consecutiveFailures: 0,
        coverageStatus: "healthy",
        jobsObserved: 0,
        relevantJobs: 0,
        contactName: null,
        contactTitle: null,
        contactEmail: null,
        contactEmailStatus: null,
        contactLinkedInUrl: null,
        companyDomain: null,
        contactSource: "d1",
        isExecutiveFallback: false,
        archivedAt: null,
        revision: 1,
      },
    ];
    const html = renderCompanies(rows);
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("safe external links", () => {
  it("allows http(s) and rejects javascript: and other schemes", () => {
    expect(safeHref("https://example.com/job")).toBe("https://example.com/job");
    expect(safeHref("http://example.com")).toBe("http://example.com");
    expect(safeHref("javascript:alert(1)")).toBe("");
    expect(safeHref("data:text/html,x")).toBe("");
    expect(safeHref(null)).toBe("");
  });
  it("renders unsafe URLs as plain escaped text, not a link", () => {
    const out = extLink("javascript:alert(1)", "Click");
    expect(out).not.toContain("href");
    expect(out).toBe("Click");
  });
});

describe("email status never implies verification for inferred addresses", () => {
  it("labels unverified addresses as inferred, not verified", () => {
    const badge = emailBadge("unverified", true);
    expect(badge).toContain("inferred");
    expect(badge).not.toContain("verified<");
  });
  it("labels valid and user_verified distinctly and as verified", () => {
    expect(emailBadge("valid", true)).toContain("verified");
    expect(emailBadge("user_verified", true)).toContain("user-verified");
  });
  it("shows none when there is no address", () => {
    expect(emailBadge("unverified", false)).toContain("none");
  });
});

describe("settings never renders secret values", () => {
  it("shows only configured/not-configured, never a value", () => {
    const data: SettingsData = {
      catalogVersion: "v1",
      watchlistVersion: "w1",
      vars: { PUBLIC_BASE_URL: "https://x.dev", GMAIL_SENDER_EMAIL: "a@b.com" },
      outreachEnabled: true,
      secrets: [
        { name: "TELEGRAM_BOT_TOKEN", configured: true },
        { name: "WIZA_API_KEY", configured: false },
      ],
      featureFlags: [{ key: "bulk_wiza_enabled", value: "0" }],
      targetLocations: [
        { id: 1, kind: "london", label: "London", matchValue: null },
      ],
    };
    const html = renderSettings(data);
    expect(html).toContain("configured");
    expect(html).toContain("not configured");
    expect(html).toContain('class="config-key"');
    expect(html).toContain("PUBLIC_<wbr>BASE_<wbr>URL");
    // Structurally, render only receives booleans for secrets — assert the
    // page never contains a token-like secret string.
    expect(html).not.toMatch(/[A-Za-z0-9_-]{30,}/);
  });
});
