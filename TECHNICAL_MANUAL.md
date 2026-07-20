# Job Radar technical manual

Version 1.4.0 — 20 July 2026

Each matching role produces one complete initial Telegram alert. A role with
no contact contains job details only. A role with a contact but no send-safe
email adds the contact only. When the private deployment has a `valid` or
`user_verified` email and outreach is enabled, the Worker creates the draft
and approval link using local D1 work before sending, so the same alert also
contains the verified address and review link. Contact discovery and external
enrichment never run in this delivery path.

Settings configuration keys wrap only after underscores, preventing long names
such as `MAX_COMPANIES_PER_INVOCATION` from splitting mid-word without changing
the dashboard design system.

The Overview dashboard separates rolling hourly coverage from the latest
one-minute cron slice. It shows checked feeds in the target window, due and
overdue counts, current batch capacity, estimated full-cycle duration, and the
next due employer so small per-minute batches are easier to interpret.

The public template keeps employer feed configuration but excludes real contact
names, titles, email addresses, and Lee-specific deployment identifiers. Forked
users should build their own contact layer privately through the dashboard.

## Architecture

Job Radar is a single Cloudflare Worker with a D1 database.

1. A one-minute cron invokes the scheduler.
2. The scheduler claims up to `MAX_COMPANIES_PER_INVOCATION` employers that are
   due, spreading providers over time.
3. Provider adapters in `src/fetchers.ts` read public ATS feeds.
4. Rules in `src/matching.ts` classify titles and locations.
5. D1 stores target locations, run summaries, observations, baselines,
   suppressions, health, and alerts.
6. Relevant jobs enter `alert_outbox`; Telegram delivery retries independently
   so a transient notification failure cannot lose a discovered job.
7. `/health` exposes non-secret operational status.
8. `/dashboard` and its mutation API require a valid Cloudflare Access JWT and
   the configured administrator email.

## Catalog ownership

`src/companies.ts` is the seed catalog. Migration `0014_editable_catalog.sql`
adds D1 ownership metadata, audit logging, archive support, secondary contacts,
and optimistic revisions.

- Seed rows can be refreshed by a catalog-version change.
- A dashboard edit marks a row `dashboard_managed`.
- Synchronization never overwrites a dashboard-managed row.
- Remove archives the D1 row so historical observations remain intact.
- Adding a feed validates its ATS response before activation.
- Existing jobs are baseline-suppressed unless the administrator explicitly
  chooses to alert on them.

Migration `0014_editable_catalog.sql` is designed as a normal one-time D1
migration, not as a repeatedly re-runnable script. The active display-name
unique index also means a seed row cannot be reactivated with the same visible
name as a dashboard-created row; rename or archive one row before reactivation.

## Location targeting

Migration `0015_location_preferences_and_runs.sql` adds `target_locations`.
The starter seeds London only. The dashboard Settings page can replace the
target-location list with built-in profiles for London, New York City, and
remote-US roles, or with plain-text custom locations. Empty lists, unknown
kinds, duplicate entries, and overlong values are rejected, and every
replacement is recorded in `catalog_audit_log`.

Missing, global, worldwide, and ambiguous remote-only locations remain eligible
so incomplete ATS data does not silently hide a suitable role.

## Run summaries

Migration `0015_location_preferences_and_runs.sql` also adds `scheduled_runs`.
Every cron invocation records start/completion time, status, employers checked,
watchlist pages checked, jobs observed, title matches, location matches, alerts
queued, alerts delivered, failures, duration, and terminal errors. The Overview
page shows the latest run so operators can see what the last cycle found
without querying D1.

## Data safety

- External URLs must be public HTTPS destinations.
- D1 writes use parameterized queries.
- Mutations require same-origin JSON and a matching CSRF cookie/header.
- Access JWT signatures, issuer, audience, expiry, and allowed email are
  verified inside the Worker.
- Dashboard configuration fails closed when Access is absent.
- Secret settings are shown only as configured/not configured.
- Outreach is off by default and requires explicit human approval per email.

## Required configuration

The core requires:

- D1 binding `DB`
- `TELEGRAM_BOT_TOKEN` Worker secret
- `TELEGRAM_CHAT_ID` Worker secret

Run all migrations before deployment. `npm run setup:check` rejects the
placeholder D1 ID.

The dashboard additionally requires:

- `CF_ACCESS_TEAM_DOMAIN`
- `CF_ACCESS_AUD`
- `DASHBOARD_ALLOWED_EMAIL`

Optional outreach and enrichment bindings are documented in the source and
surface as configured/not configured in dashboard Settings.

The public template intentionally excludes real contacts. Use
`contacts.example.csv` and `docs/CONTACT_ENRICHMENT.md` as workflow examples,
then add verified contacts privately through the dashboard.

## Reliability

- Feed failures use per-employer retry state.
- Provider maintenance is grouped rather than producing one alert per company.
- Career-page changes require manual feed re-verification.
- Coverage baselines detect unexpectedly empty or contracting feeds.
- Alerts retry with backoff and become visible as dead letters after terminal
  failure.
- The observation ledger explains why each vacancy was excluded, suppressed,
  queued, or delivered.
- The latest scheduled run explains what the last cron cycle checked and found.

## Release procedure

1. `npm run check`
2. `npm run deploy:dry-run`
3. review the diff for catalog, matching, auth, notification, and migration risk
4. apply new remote D1 migrations
5. deploy from a clean commit
6. confirm `/health`
7. test dashboard authentication and a non-destructive edit
8. use a send-to-self canary before enabling outreach

## Change log

- **1.0.0:** Published a reusable, privacy-sanitized starter with editable
  catalog, reliable alerting, coverage monitoring, dashboard authentication,
  and optional outreach integrations.
- **1.1.0:** Added dashboard-editable target locations, London-only template
  defaults, and latest scheduled-run findings.
- **1.2.0:** Removed real contact names/titles from the public template,
  replaced Lee-specific test/demo/runtime identifiers with placeholders or
  runtime-derived values, and documented optional secrets and SSRF boundaries.
- **1.3.0:** Clarified Overview dashboard metrics by separating rolling coverage
  from the latest one-minute cron slice.
