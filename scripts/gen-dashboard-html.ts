// Dev-only: render each dashboard page to a static HTML file with
// representative mock data, for screenshotting and visual review. Not part of
// the Worker runtime. Bundled with esbuild and run under node.

import { writeFileSync } from "node:fs";
import { shell, renderOverview, renderCompanies, companiesScript } from "../src/dashboard/render";
import {
  renderCompanyDetail,
  renderJobs,
  renderContacts,
  renderReliability,
  renderOutreach,
  renderSettings,
  renderNewCompany,
  catalogEditorScript,
} from "../src/dashboard/pages";
import type {
  OverviewData,
  CompanyListRow,
  CompanyDetail,
  JobRow,
  ContactRow,
  IncidentsData,
  SettingsData,
  JobsQuery,
} from "../src/dashboard/queries";

const now = Date.now();
const OUT = process.argv[2] ?? "/tmp";

const companies: CompanyListRow[] = [
  {
    key: "Acme", name: "Acme", displayName: "Acme", kind: "feed", provider: "greenhouse", identifier: "acme", url: null, careersUrl: "https://acme.com/careers",
    enabled: true, lastSuccessAt: now - 12 * 60000, nextCheckAt: now + 40 * 60000,
    consecutiveFailures: 0, coverageStatus: "healthy", jobsObserved: 24, relevantJobs: 3,
    contactName: "Jane Roe", contactTitle: "Head of Talent Acquisition",
    contactEmail: "jane@acme.com", contactEmailStatus: "valid", contactSource: "d1", isExecutiveFallback: false,
    archivedAt: null, revision: 2,
  },
  {
    key: "Globex", name: "Globex", displayName: "Globex", kind: "feed", provider: "workday", identifier: "globex", url: null, careersUrl: "https://globex.com/careers",
    enabled: true, lastSuccessAt: now - 3 * 3600000, nextCheckAt: now - 60000,
    consecutiveFailures: 3, coverageStatus: "warning", jobsObserved: 2, relevantJobs: 1,
    contactName: "John Doe", contactTitle: "Founder & CEO (executive fallback)",
    contactEmail: "john@globex.com", contactEmailStatus: "unverified", contactSource: "d1", isExecutiveFallback: true,
    archivedAt: null, revision: 1,
  },
  {
    key: "Initech", name: "Initech", displayName: "Initech", kind: "feed", provider: "lever", identifier: "initech", url: null, careersUrl: null,
    enabled: true, lastSuccessAt: now - 90 * 60000, nextCheckAt: now + 10 * 60000,
    consecutiveFailures: 0, coverageStatus: "healthy", jobsObserved: 11, relevantJobs: 0,
    contactName: null, contactTitle: null, contactEmail: null, contactEmailStatus: null,
    contactSource: "d1", isExecutiveFallback: false,
    archivedAt: null, revision: 1,
  },
  {
    key: "Umbrella", name: "Umbrella", displayName: "Umbrella", kind: "watchlist", provider: null, identifier: null, url: "https://umbrella.test/careers", careersUrl: null,
    enabled: true, lastSuccessAt: now - 55 * 60000, nextCheckAt: now + 5 * 60000,
    consecutiveFailures: 1, coverageStatus: "failing", jobsObserved: 0, relevantJobs: 0,
    contactName: "Alex Kim", contactTitle: "Chief People Officer", contactEmail: "alex@umbrella.test",
    contactEmailStatus: "user_verified", contactSource: "d1", isExecutiveFallback: false,
    archivedAt: null, revision: 1,
  },
];

const jobs: JobRow[] = [
  { company: "Acme", jobId: "j1", title: "VP Talent Acquisition", location: "London, UK", url: "https://acme.com/j1", decision: "alert_queued", reason: null, firstObservedAt: now - 3 * 3600000, lastObservedAt: now - 30 * 60000, alertedAt: null },
  { company: "Acme", jobId: "j2", title: "Account Executive", location: "Berlin", url: "https://acme.com/j2", decision: "title_excluded", reason: "title_filter", firstObservedAt: now - 4 * 3600000, lastObservedAt: now - 30 * 60000, alertedAt: null },
  { company: "Globex", jobId: "j3", title: "Head of Recruiting", location: "New York, NY", url: "https://globex.com/j3", decision: "alerted", reason: null, firstObservedAt: now - 26 * 3600000, lastObservedAt: now - 60 * 60000, alertedAt: now - 25 * 3600000 },
];

const overview: OverviewData = {
  catalogVersion: "2026-07-20.19", watchlistVersion: "2026-07-19.5", generatedAt: now,
  lastSuccessfulRunAt: now - 40000, activeFeeds: 225, watchlistEmployers: 23, permanentlyPending: 0,
  latestRun: {
    startedAt: now - 40_000, completedAt: now - 36_800, status: "succeeded",
    companiesChecked: 4, watchlistPagesChecked: 1, jobsObserved: 132,
    titleMatches: 2, locationMatches: 1, alertsQueued: 1, alertsDelivered: 1,
    failures: 0, durationMs: 3_200,
  },
  dueEmployers: 4, failingFeeds: 3, failingWatchlistPages: 1, openCoverageIncidents: 1,
  pendingAlerts: 2, deadLetterAlerts: 1, observationsRecent: 1840, relevantJobsRecent: 12,
  contacts: { verified: 96, unverified: 122, missingEmail: 27, missingLeader: 2 },
};

const detail: CompanyDetail = {
  base: companies[1]!,
  recentJobs: jobs.filter((j) => j.company === "Globex"),
  coverageIncidents: [
    { source_type: "company", status: "open", reason: "feed_job_count_collapsed_below_20_percent", baseline_count: 40, observed_count: 2, consecutive_count: 2, last_detected_at: now - 30 * 60000 },
  ],
  outreachCases: [
    { id: 1, status: "awaiting_approval", job_title: "Head of Recruiting", contact_name: "John Doe", sent_at: null, updated_at: now - 60 * 60000 },
  ],
  verificationEvidence: [
    { provider: "wiza", status: "not_found", candidate_classification: "WEAKLY_INFERRED", verified_email: null, verified_at: null },
    { provider: "hunter", status: "accept_all", hunter_score: 62, checked_at: now - 2 * 3600000 },
  ],
  secondaryContacts: [
    { id: 1, contact_name: "Sam Talent", contact_title: "Recruiting Director", contact_email: "sam@globex.com", contact_email_status: "unverified", revision: 1, updated_at: now - 3600000 },
  ],
  auditLog: [
    { actor: "admin@example.com", action: "update", created_at: now - 3600000 },
  ],
};

const contacts: ContactRow[] = companies.map((c) => ({
  key: c.key, company: c.name, kind: c.kind, contactName: c.contactName, contactTitle: c.contactTitle,
  contactEmail: c.contactEmail, contactEmailStatus: c.contactEmailStatus,
  isExecutiveFallback: c.isExecutiveFallback,
  outreachEligible: c.contactEmailStatus === "valid" || c.contactEmailStatus === "user_verified",
  contactSource: c.contactSource,
}));

const incidents: IncidentsData = {
  coverageIncidents: [
    { source_type: "company", source_name: "Globex", status: "open", reason: "feed_job_count_collapsed_below_20_percent", baseline_count: 40, observed_count: 2, last_detected_at: now - 30 * 60000 },
  ],
  deadLetters: [
    { company: "Globex", job_id: "jx", title: "Old Role", attempts: 12, last_error: "Telegram 429", updated_at: now - 6 * 3600000 },
  ],
  feedFailuresByProvider: [{ provider: "workday", count: 3, companies: ["Globex", "Foo", "Bar"] }],
  watchlistFailures: [{ name: "Umbrella", consecutiveFailures: 1, lastError: "HTTP 403" }],
};

const outreach = {
  rows: [
    { company: "Acme", job_title: "VP Talent Acquisition", status: "awaiting_approval", contact_name: "Jane Roe", contact_email_status: "valid", updated_at: now - 60 * 60000 },
    { company: "Globex", job_title: "Head of Recruiting", status: "sent", contact_name: "John Doe", contact_email_status: "valid", updated_at: now - 2 * 3600000 },
  ] as Record<string, unknown>[],
  total: 2,
  enabled: true,
};

const settings: SettingsData = {
  catalogVersion: "2026-07-20.19", watchlistVersion: "2026-07-19.5",
  vars: { CHECK_INTERVAL_MINUTES: "60", MAX_COMPANIES_PER_INVOCATION: "4", FAILURE_RETRY_MINUTES: "60", PUBLIC_BASE_URL: "https://job-radar.example.com", GMAIL_SENDER_EMAIL: "admin@example.com" },
  outreachEnabled: true,
  secrets: [
    { name: "TELEGRAM_BOT_TOKEN", configured: true }, { name: "WIZA_API_KEY", configured: true },
    { name: "LUSHA_API_KEY", configured: false }, { name: "GOOGLE_GMAIL_REFRESH_TOKEN", configured: true },
  ],
  featureFlags: [{ key: "bulk_wiza_enabled", value: "0" }, { key: "hunter_verification_enabled", value: "0" }],
  targetLocations: [
    { id: 1, kind: "london", label: "London", matchValue: null },
    { id: 2, kind: "new_york_city", label: "New York City", matchValue: null },
    { id: 3, kind: "remote_us", label: "Remote — United States", matchValue: null },
  ],
};

const jobsQuery: JobsQuery = { decision: null, company: null, from: null, to: null, limit: 50, offset: 0 };
const jobsUrl = new URL("https://w.dev/dashboard/jobs");

const pages: [string, string, string, string?][] = [
  ["overview", "Overview", renderOverview(overview)],
  ["companies", "Companies", renderCompanies(companies), companiesScript],
  ["company-new", "Add employer", renderNewCompany(), catalogEditorScript],
  ["company-detail", "Globex", renderCompanyDetail(detail), catalogEditorScript],
  ["jobs", "Jobs", renderJobs({ rows: jobs, total: 3 }, jobsQuery, jobsUrl)],
  ["contacts", "Contacts", renderContacts(contacts), companiesScript],
  ["reliability", "Reliability", renderReliability(incidents)],
  ["outreach", "Outreach", renderOutreach(outreach)],
  ["settings", "Settings", renderSettings(settings)],
];

const navFor: Record<string, string> = {
  overview: "overview", companies: "companies", "company-new": "companies", "company-detail": "companies",
  jobs: "jobs", contacts: "contacts", reliability: "reliability", outreach: "outreach", settings: "settings",
};

const eyebrowFor: Record<string, string> = {
  overview: "Operations", companies: "Monitoring", "company-new": "Catalog", "company-detail": "Employer",
  jobs: "Observations", contacts: "Completeness", reliability: "Health", outreach: "Workflow", settings: "Configuration",
};

for (const [slug, title, body, script] of pages) {
  const html = shell({ title, active: navFor[slug] as never, eyebrow: eyebrowFor[slug], body, extraScript: script });
  writeFileSync(`${OUT}/dash-${slug}.html`, html);
  console.log(`wrote ${OUT}/dash-${slug}.html`);
}
