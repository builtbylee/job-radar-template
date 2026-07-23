import {
  applyD1Migrations,
  env,
  reset,
  type D1Migration,
} from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import { markJobContactedManually } from "../src/dashboard/mutations";
import { formatFollowUpReadyTelegram } from "../src/outreach";

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

beforeEach(async () => {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

describe("manual outreach tracking", () => {
  it("records the channel and schedules a five-day follow-up", async () => {
    const now = Date.now();
    await testEnv.DB.prepare(
      `INSERT INTO companies (
         name, display_name, provider, identifier, enabled, next_check_at,
         created_at, updated_at
       ) VALUES ('ExampleCo', 'ExampleCo', 'greenhouse', 'example', 1, ?, ?, ?)`,
    )
      .bind(now, now, now)
      .run();
    await testEnv.DB.prepare(
      `INSERT INTO job_observations (
         company, job_id, title, url, location, decision, reason,
         first_observed_at, last_observed_at
       ) VALUES ('ExampleCo', 'job-1', 'Director of Talent Acquisition',
                 'https://example.com/jobs/1', 'London', 'alerted', NULL, ?, ?)`,
    )
      .bind(now, now)
      .run();
    const contactedAt = now - 60_000;
    const request = new Request("https://job-radar.test/dashboard/api/jobs/manual-contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        company: "ExampleCo",
        jobId: "job-1",
        method: "linkedin",
        contactedAt,
        note: "Sent a connection note",
      }),
    });

    const result = await markJobContactedManually(
      request,
      testEnv,
      "owner@example.com",
    );
    const row = await testEnv.DB.prepare(
      `SELECT contact_method, contacted_manually_at, follow_up_at,
              follow_up_status, manual_contact_note
       FROM outreach_cases WHERE company = 'ExampleCo' AND job_id = 'job-1'`,
    ).first<Record<string, unknown>>();

    expect(result.followUpAt).toBe(contactedAt + 5 * 24 * 60 * 60_000);
    expect(row).toMatchObject({
      contact_method: "linkedin",
      contacted_manually_at: contactedAt,
      follow_up_at: result.followUpAt,
      follow_up_status: null,
      manual_contact_note: "Sent a connection note",
    });
  });
});

describe("follow-up notification", () => {
  it("contains one review link and escapes user-controlled labels", () => {
    const message = formatFollowUpReadyTelegram({
      company: "Example & Co",
      jobTitle: "<Director>",
      contactName: "Alex Example",
      reviewUrl: "https://example.com/review?token=opaque",
    });

    expect(message).toContain("Example &amp; Co");
    expect(message).toContain("&lt;Director&gt;");
    expect(message.match(/https:\/\/example\.com\/review/g)).toHaveLength(1);
  });
});
