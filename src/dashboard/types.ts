// Shared types and configuration for the authenticated dashboard.

import type { DashboardAuthConfig } from "./auth";

// Only the bindings the dashboard actually needs. Kept narrow so the dashboard
// cannot accidentally touch scheduler/outreach mutation surfaces.
export interface DashboardEnv {
  readonly DB: D1Database;
  readonly OUTREACH_ENABLED: string;
  // Non-secret Access configuration (added to wrangler.jsonc vars).
  readonly CF_ACCESS_TEAM_DOMAIN?: string;
  readonly CF_ACCESS_AUD?: string;
  readonly DASHBOARD_ALLOWED_EMAIL?: string;
  // Non-secret operational vars surfaced read-only in Settings.
  readonly CHECK_INTERVAL_MINUTES?: string;
  readonly MAX_COMPANIES_PER_INVOCATION?: string;
  readonly FAILURE_RETRY_MINUTES?: string;
  readonly PUBLIC_BASE_URL?: string;
  readonly GMAIL_SENDER_EMAIL?: string;
  readonly CONTACT_ENRICHMENT_MAX_PER_INVOCATION?: string;
  readonly CONTACT_ENRICHMENT_DAILY_LIMIT?: string;
  readonly STARTER_CATALOG_MODE?: string;
  readonly COMPANY_DISCOVERY_DAILY_LIMIT?: string;
  readonly COMPANY_DISCOVERY_RESULT_LIMIT?: string;
  // Secret bindings — presence only is ever inspected, never the value.
  readonly TELEGRAM_BOT_TOKEN?: string;
  readonly TELEGRAM_CHAT_ID?: string;
  readonly WIZA_API_KEY?: string;
  readonly LUSHA_API_KEY?: string;
  readonly HUNTER_API_KEY?: string;
  readonly BETTERCONTACT_API_KEY?: string;
  readonly FULLENRICH_API_KEY?: string;
  readonly PDL_API_KEY?: string;
  readonly GOOGLE_GMAIL_CLIENT_ID?: string;
  readonly GOOGLE_GMAIL_CLIENT_SECRET?: string;
  readonly GOOGLE_GMAIL_REFRESH_TOKEN?: string;
}

export function authConfig(env: DashboardEnv): DashboardAuthConfig {
  return {
    teamDomain: (env.CF_ACCESS_TEAM_DOMAIN ?? "").replace(/\/$/, ""),
    aud: env.CF_ACCESS_AUD ?? "",
    allowedEmail: env.DASHBOARD_ALLOWED_EMAIL ?? "",
  };
}

// Contact email verification vocabulary (mirrors ContactEmailStatus in
// companies.ts). Kept as a local const so the dashboard never invents a value.
export const EMAIL_STATUSES = ["user_verified", "valid", "unverified"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export function isVerifiedStatus(status: string | null): boolean {
  return status === "valid" || status === "user_verified";
}

// Coverage status derived from incidents + consecutive failures.
export type CoverageStatus = "healthy" | "warning" | "failing";
