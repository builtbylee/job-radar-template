# Job Radar project context

Job Radar is a Cloudflare Worker + D1 application for discovering senior
recruiting leadership vacancies and alerting through Telegram.

## Guardrails

- Never commit secrets, provider exports, or person-specific email datasets.
- Never publish real contact names or recruiting-leader research in the public
  template; those belong only in a user's private deployment.
- Preserve the reliable alert outbox and observation ledger.
- Treat matching, notifications, authentication, migrations, and outreach as
  release-critical.
- Keep outreach disabled by default and preserve human approval before send.
- Dashboard mutations must remain Access-authenticated, same-origin,
  CSRF-protected, validated, parameterized, and audited.
- Seed synchronization must not overwrite dashboard-managed catalog rows.
- Template target locations seed London only. Additional locations belong in
  dashboard Settings, not hardcoded personal defaults.
- Template starter employers are directory entries by default. Do not make all
  feeds active unless `STARTER_CATALOG_MODE=all` is an explicit operator choice.

## Validation

Run:

```bash
npm run check
npm run deploy:dry-run
```

Apply migrations and verify `/health` after deployment. Authentication and
notification changes also require runtime canaries.

## Recently completed

- 2026-07-23: Added reply-aware, approval-gated follow-ups. Gmail checks are
  metadata-only, genuine replies suppress the reminder, automatic replies do
  not, and no follow-up can send without a fresh human approval. Added the
  dedicated Jobs action for manually logged email, LinkedIn, phone, or other
  outreach with a five-day reminder.
- 2026-07-22: Added optional PDL-backed company-name autocomplete and wider
  sector discovery. Provider calls stay server-side; credit-bearing searches
  require explicit confirmation, use normalized D1 caches and concurrency
  claims, obey per-search/daily caps, and save unknown companies as inactive
  candidates until a real career feed is validated.
- 2026-07-22: Added an optional provider-neutral contact enrichment queue for
  Hunter, Wiza, Lusha, BetterContact, and FullEnrich. Requests require explicit
  confirmation, obey spend and retry limits, never block alerts, and quarantine
  results until identity review and optimistic-revision acceptance. Added a
  sector-filtered Discover page that can add known starter feeds without ATS
  configuration.
- 2026-07-20: Made each new match produce one complete initial Telegram alert.
  Verified contacts include the email and pre-created draft review link;
  contacts without a send-safe email remain contact-only; roles without a
  contact remain job-only. External enrichment stays outside alert delivery.
- 2026-07-20: Made long Settings configuration keys wrap only at underscores
  instead of splitting mid-word, without changing the visual system.
- 2026-07-20: Clarified Overview dashboard metrics by separating rolling
  hourly coverage from the latest one-minute cron slice. The dashboard now
  shows checked feeds in the target window, due and overdue counts, current
  batch capacity, estimated full-cycle duration, and the next due employer
  without changing cadence, matching, alerts, or the visual system.
- 2026-07-20: Removed real contact names/titles from the public template,
  replaced Lee-specific demo/runtime identifiers, documented optional secret
  names, and added `.DS_Store` hygiene.
- 2026-07-20: Added the dashboard favicon using the existing radar mark and
  fixed padding on the latest scheduled-run detail row.
- 2026-07-20: Added dashboard-editable target locations and latest
  scheduled-run findings. The reusable template seeds London only while still
  offering built-in London, New York City, remote-US, and custom target
  profiles through Settings.
- 2026-07-20: Created the privacy-sanitized reusable starter. Kept employer
  feeds, removed real contacts, person-specific email addresses, and deployment
  identifiers, and documented setup, authentication, and provider-neutral
  contact enrichment.
