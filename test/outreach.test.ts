import { describe, expect, it } from "vitest";

import {
  buildOutreachDraft,
  chooseHiringManager,
  isVerifiedContactEmailStatus,
  isWizaCreditExhaustion,
} from "../src/outreach";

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
