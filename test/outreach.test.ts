import {
  applyD1Migrations,
  env,
  reset,
  type D1Migration,
} from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import {
  buildOutreachDraft,
  chooseHiringManager,
  isVerifiedContactEmailStatus,
  isWizaCreditExhaustion,
  prepareAlertOutreach,
  type OutreachEnv,
} from "../src/outreach";
import { formatAlert } from "../src/index";
import type { CompanyDefinition } from "../src/companies";

const testEnv = env as Env & {
  TEST_MIGRATIONS: D1Migration[];
};

beforeEach(async () => {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

const baseCompany: CompanyDefinition = {
  name: "ExampleCo",
  displayName: "ExampleCo",
  provider: "greenhouse",
  identifier: "example",
};
const job = {
  id: "123",
  title: "Director of Talent Acquisition",
  url: "https://example.com/jobs/123",
  location: "London",
};

describe("single-message alert preparation", () => {
  it("creates the reviewable draft before formatting a verified-contact alert", async () => {
    const now = 10_000;
    await testEnv.DB.prepare(
      `INSERT INTO companies (
         name, display_name, provider, identifier, enabled, next_check_at,
         created_at, updated_at
       ) VALUES ('ExampleCo', 'ExampleCo', 'greenhouse', 'example', 1, ?, ?, ?)`,
    )
      .bind(now, now, now)
      .run();
    const company: CompanyDefinition = {
      ...baseCompany,
      contactName: "Alex Recruiter",
      contactTitle: "Global Head of Talent Acquisition",
      contactEmail: "alex@example.com",
      contactEmailStatus: "user_verified",
    };
    const outreach = await prepareAlertOutreach(
      {
        ...(testEnv as unknown as OutreachEnv),
        OUTREACH_ENABLED: "true",
        PUBLIC_BASE_URL: "https://example.com",
      },
      company,
      job,
      now,
    );
    const message = formatAlert(company, job, outreach);

    expect(message).toContain("Alex Recruiter");
    expect(message).toContain("alex@example.com");
    expect(message).toContain("Review, approve or reject draft");
    expect(
      await testEnv.DB.prepare(
        "SELECT status FROM outreach_cases WHERE company = 'ExampleCo' AND job_id = '123'",
      ).first<string>("status"),
    ).toBe("awaiting_approval");
  });

  it("includes a contact but no email or draft when the address is not verified", async () => {
    const company: CompanyDefinition = {
      ...baseCompany,
      contactName: "Alex Recruiter",
      contactTitle: "Global Head of Talent Acquisition",
      contactEmail: "guessed@example.com",
      contactEmailStatus: "unverified",
    };
    const outreach = await prepareAlertOutreach(
      testEnv as unknown as OutreachEnv,
      company,
      job,
      10_000,
    );
    const message = formatAlert(company, job, outreach);

    expect(message).toContain("Alex Recruiter");
    expect(message).not.toContain("guessed@example.com");
    expect(message).not.toContain("Outreach draft ready");
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM outreach_cases",
      ).first<number>("count"),
    ).toBe(0);
  });

  it("formats only the job when there is no contact", async () => {
    const outreach = await prepareAlertOutreach(
      testEnv as unknown as OutreachEnv,
      baseCompany,
      job,
      10_000,
    );
    const message = formatAlert(baseCompany, job, outreach);

    expect(message).toContain("New role at ExampleCo");
    expect(message).not.toContain("Known contact");
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM outreach_cases",
      ).first<number>("count"),
    ).toBe(0);
  });
});

describe("chooseHiringManager", () => {
  it("selects the strongest recruiting leader with a verified work email", () => {
    const selected = chooseHiringManager([
      {
        full_name: "US Leader",
        title: "Head of Talent Acquisition",
        location: "San Francisco, United States",
        email: "us.leader@example.com",
        email_status: "valid",
        email_type: "work",
      },
      {
        full_name: "London Leader",
        title: "Head of Talent Acquisition",
        location: "London, United Kingdom",
        email: "london.leader@example.com",
        email_status: "valid",
        email_type: "work",
      },
    ]);

    expect(selected).toMatchObject({
      name: "London Leader",
      email: "london.leader@example.com",
      emailStatus: "valid",
    });
  });

  it("rejects risky, personal, and non-leadership contacts", () => {
    expect(
      chooseHiringManager([
        {
          full_name: "Risky Leader",
          title: "Global Head of Recruiting",
          email: "risky@example.com",
          email_status: "risky",
          email_type: "work",
        },
        {
          full_name: "Personal Leader",
          title: "VP Talent Acquisition",
          email: "personal@example.com",
          email_status: "valid",
          email_type: "personal",
        },
        {
          full_name: "Valid Engineer",
          title: "VP Engineering",
          email: "engineer@example.com",
          email_status: "valid",
          email_type: "work",
        },
      ]),
    ).toBeNull();
  });
});

describe("buildOutreachDraft", () => {
  it("builds a generic role-specific draft", () => {
    const draft = buildOutreachDraft({
      company: "Sierra",
      jobTitle: "Head of Talent Acquisition",
      contactName: "Michelle Example",
    });

    expect(draft.subject).toBe(
      "Interest in Head of Talent Acquisition at Sierra",
    );
    expect(draft.text).toContain("Hi Michelle,");
    expect(
      draft.text.match(/Would you be open to a brief conversation\?/g),
    ).toHaveLength(1);
  });
});

describe("isVerifiedContactEmailStatus", () => {
  it("accepts Wiza-valid and directly user-verified work emails", () => {
    expect(isVerifiedContactEmailStatus("valid")).toBe(true);
    expect(isVerifiedContactEmailStatus("user_verified")).toBe(true);
    expect(isVerifiedContactEmailStatus("unverified")).toBe(false);
    expect(isVerifiedContactEmailStatus(null)).toBe(false);
  });
});

describe("isWizaCreditExhaustion", () => {
  it("recognizes Wiza's zero-credit response without treating other errors alike", () => {
    expect(
      isWizaCreditExhaustion(
        new Error(
          "Wiza request failed with HTTP 400: You have no API credits left.",
        ),
      ),
    ).toBe(true);
    expect(
      isWizaCreditExhaustion(
        new Error("Wiza request failed with HTTP 429"),
      ),
    ).toBe(false);
  });
});
