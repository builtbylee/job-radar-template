# Job Radar technical manual

Version 1.7.0 — 23 July 2026

Migration `0021_reply_aware_followups.sql` adds channel-aware manual outreach
tracking and a five-day, approval-gated follow-up state machine. Gmail outreach
uses metadata-only message and thread lookups to detect genuine human replies;
message bodies are not fetched or stored. Automatic replies and out-of-office
messages are ignored. If no reply is found, one editable follow-up draft is
shown in Dashboard → Outreach and linked from one Telegram notification.
Follow-ups never auto-send, and ambiguous Gmail sends are reconciled by their
deterministic Message-ID without resending.

Dashboard → Jobs includes **Mark as contacted manually**. The action records
the channel, date, optional note, cancels any unsent approval, and schedules
the same five-day reminder. Manual channels do not claim automatic reply
detection.

Migration `0020_company_discovery_provider.sql` adds normalized server-side
company-discovery caches, inactive employer candidates, and daily provider
usage accounting. The optional People Data Labs adapter provides free
company-name autocomplete and explicitly confirmed, credit-bearing sector
searches. Autocomplete is cached for 24 hours; sector results for seven days.
Concurrent identical requests are claimed in D1 so they cannot spend credits
twice, and an atomic daily reservation prevents the configured cap from being
exceeded. API keys remain Worker secrets and raw provider responses are not
stored.

External company selections are saved with `needs_feed` status. They do not
enter the active monitoring catalog until the administrator supplies a valid
ATS or watchlist configuration through the existing add-company workflow.

Migration `0019_contact_enrichment_and_directory.sql` adds a provider-neutral,
review-gated contact enrichment queue and a sector-indexed employer directory.
Hunter, Wiza, Lusha, BetterContact, and FullEnrich are optional bring-your-own-
key adapters. Requests are explicitly initiated from an employer page, subject
to per-invocation and daily submission limits, processed outside alert delivery,
and stored as quarantined results until the administrator accepts or rejects
them. No adapter requests phone data or persists raw provider responses.

Dashboard → Discover reads a versioned directory derived from the starter feed
and watchlist catalog. A user can filter by sector and add or restore an
employer without knowing its ATS slug. The normal dashboard ownership ratchet
then protects that employer from later seed synchronization.

The reusable template sets `STARTER_CATALOG_MODE=directory`, so the starter
catalog is a discovery source rather than an automatically enabled target
list. `all` retains the legacy behavior. Switching to directory mode does not
archive existing monitored rows; switching to all enables the full starter
catalog on the next synchronization.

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

Optional wider employer discovery uses the `PDL_API_KEY` Worker secret.
`COMPANY_DISCOVERY_RESULT_LIMIT` defaults to `10` results/maximum credits per
sector search and `COMPANY_DISCOVERY_DAILY_LIMIT` defaults to `20` credits per
UTC day. The maintained directory and local autocomplete work without PDL.

Optional enrichment controls are
`CONTACT_ENRICHMENT_MAX_PER_INVOCATION` (default `1`) and
`CONTACT_ENRICHMENT_DAILY_LIMIT` (default `10` new submissions per UTC day).
API keys are Worker secrets named `HUNTER_API_KEY`, `WIZA_API_KEY`,
`LUSHA_API_KEY`, `BETTERCONTACT_API_KEY`, and `FULLENRICH_API_KEY`.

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
- **1.4.0:** Delivered complete Telegram alerts immediately and preserved the
  existing dashboard design while clarifying operational metrics.
- **1.5.0:** Added review-gated, budget-capped contact enrichment and a
  sector-filtered employer directory for low-friction catalog setup.
- **1.6.0:** Added optional PDL-backed company autocomplete and wider sector
  discovery with normalized caching, explicit spend confirmation, concurrency
  claims, daily limits, and inactive feed candidates.
- **1.7.0:** Added reply-aware, human-approved Gmail follow-ups and a dedicated
  manual-contact action with channel/date/note tracking and five-day reminders.
