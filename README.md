# Job Radar

Job Radar monitors company career feeds for senior recruiting and talent
leadership roles, filters them by title and location, and sends reliable
Telegram alerts. It runs on Cloudflare Workers and stores state in D1, so no
personal computer needs to stay online.

This starter includes:

- 225 preconfigured ATS feeds and 23 fallback career-page watchlists available
  in the employer directory
- hourly, staggered employer checks
- London location matching by default, with editable target locations in the
  dashboard
- durable alert delivery with retries and dead-letter visibility
- silent coverage-loss detection and an observation ledger
- an authenticated dashboard for companies, contacts, jobs, reliability, and
  outreach, plus latest-run findings
- a sector-filtered employer directory for adding known feeds without manual
  ATS configuration
- optional company-name autocomplete and wider sector discovery through People
  Data Labs, with server-side caching and hard credit caps
- optional, review-gated contact enrichment through Hunter, Wiza, Lusha,
  BetterContact, or FullEnrich using your own provider account
- optional, approval-gated Gmail outreach with reply-aware follow-up drafts
- one-message alert composition that degrades cleanly from draft-ready contact,
  to contact-only, to job-only

The employer catalog and feed configuration are supplied as starter data.
New installations use directory-only mode: no starter employer is monitored
until you add it from Dashboard → Discover. Set `STARTER_CATALOG_MODE` to
`"all"` before the first scheduled run only if you deliberately want every
starter feed enabled. Changing back to directory mode never silently archives
employers you already monitor.
Real contact names, person-specific email addresses, credentials, account IDs,
and deployment details are deliberately excluded. Build your own contact layer
privately and verify every contact before use.

## Deploy your copy

Prerequisites: Node.js 24+, a Cloudflare account, a Telegram bot, and Wrangler
authentication.

1. Click **Use this template** on GitHub and create your own repository.
2. Clone it, then install dependencies:

   ```bash
   npm ci
   npx wrangler login
   ```

3. Create D1 and copy the returned database ID into `wrangler.jsonc`:

   ```bash
   npx wrangler d1 create job-radar
   npm run setup:check
   ```

4. Apply the database migrations:

   ```bash
   npx wrangler d1 migrations apply job-radar --remote
   ```

5. Add Telegram credentials as Worker secrets:

   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```

6. Configure dashboard login before using `/dashboard`. Cloudflare Access is
   recommended: create a self-hosted Access application for `/dashboard` and
   `/dashboard/*`, allow your email address, then set these non-secret values in
   `wrangler.jsonc`:

   - `DASHBOARD_ALLOWED_EMAIL`
   - `CF_ACCESS_TEAM_DOMAIN`
   - `CF_ACCESS_AUD`

   If these values are blank, job alerts still work, but the dashboard denies
   every request by design.

7. Validate and deploy:

   ```bash
   npm run check
   npm run deploy:dry-run
   npm run deploy
   ```

8. Open `https://<your-worker>.workers.dev/health`. It should return
   `"status": "ok"`.

The first successful poll establishes a baseline and does not alert on every
pre-existing vacancy.

## Tailor it

- **Companies and contacts:** configure Cloudflare Access, then edit them in
  `/dashboard`. Dashboard-created changes are stored in D1 and are not
  overwritten by starter-catalog synchronization.
- **Starter catalog:** edit `src/companies.ts` if you prefer source-controlled
  changes.
- **Titles:** edit the explicit rules in `src/matching.ts` and update
  `test/matching.test.ts`.
- **Locations:** the starter seeds London only. After the dashboard is
  configured, edit target locations in Settings; built-in profiles include
  London, New York City, remote-US, and plain-text custom matches.
- **Cadence:** change `CHECK_INTERVAL_MINUTES` and
  `MAX_COMPANIES_PER_INVOCATION` in `wrangler.jsonc`.
- **Contacts:** follow [the low-friction enrichment workflow](docs/CONTACT_ENRICHMENT.md).
- **Employer discovery:** use Dashboard → Discover to filter the maintained
  starter directory by sector and add an employer's known feed or watchlist.
  For a wider database and company-name autocomplete, optionally configure
  People Data Labs as described below.
- **Dashboard login:** see [authentication options](docs/AUTHENTICATION.md).

## Optional outreach

Outreach is disabled by default. Job alerts work without Gmail, Wiza, Lusha,
Hunter, BetterContact, or FullEnrich. Before enabling outreach:

1. identify and verify the correct leader;
2. configure Gmail OAuth secrets with `gmail.send` and `gmail.readonly` scopes;
3. send a canary email to yourself;
4. preserve the draft → human approval → send workflow; and
5. change `OUTREACH_ENABLED` only after those checks pass.

Never commit credentials or contact-data exports. Use
`npx wrangler secret put <NAME>` for runtime credentials.

Alert delivery never waits for Wiza, Lusha, Hunter, BetterContact, or
FullEnrich. If a private catalog already contains a send-safe `valid` or
`user_verified` email, the Worker prepares the approval-gated draft in D1 and
includes its review link in the initial Telegram alert. Otherwise it sends the
contact-only or job-only form immediately.

Five days after a Gmail outreach email is sent, Job Radar checks only Gmail
message metadata for a genuine human reply. If none is found, it creates one
editable follow-up draft and surfaces it in Dashboard → Outreach and one
Telegram review alert. Follow-ups are never sent automatically. Automatic
replies and out-of-office messages do not suppress the reminder.

Use **Mark as contacted manually** on Dashboard → Jobs for outreach sent
outside Job Radar. Record the channel, date, and an optional note; Job Radar
cancels any unsent draft and schedules the same five-day reminder. Because
LinkedIn and external email activity is not connected to Gmail, log a reply or
dismiss the reminder manually when appropriate.

Optional secret names:

| Integration | Secret names |
| --- | --- |
| Gmail send workflow | `GOOGLE_GMAIL_CLIENT_ID`, `GOOGLE_GMAIL_CLIENT_SECRET`, `GOOGLE_GMAIL_REFRESH_TOKEN` |
| Wiza | `WIZA_API_KEY` |
| Lusha | `LUSHA_API_KEY` |
| Hunter | `HUNTER_API_KEY` |
| BetterContact | `BETTERCONTACT_API_KEY` |
| FullEnrich | `FULLENRICH_API_KEY` |
| People Data Labs company discovery | `PDL_API_KEY` |

Example:

```bash
npx wrangler secret put HUNTER_API_KEY
```

Contact enrichment is deliberately manual and review-gated: select a known
person from an employer page, choose a configured provider, confirm the
potential credit use, then accept or reject the returned identity and work
email. Results never overwrite contact data automatically. Set
`CONTACT_ENRICHMENT_MAX_PER_INVOCATION` and
`CONTACT_ENRICHMENT_DAILY_LIMIT` in `wrangler.jsonc` to cap throughput and
daily submissions. The starter defaults are one request per scheduled run and
ten new provider submissions per UTC day.

## Optional wider employer discovery

The maintained Job Radar employer directory works without an external
provider. To search the wider People Data Labs company database, add your own
key as a Worker secret:

```bash
npx wrangler secret put PDL_API_KEY
```

Company-name autocomplete is cached for 24 hours and does not consume PDL
credits. Wider sector searches run only after an explicit confirmation in the
dashboard, are cached for seven days, and may consume one credit per returned
company. `COMPANY_DISCOVERY_RESULT_LIMIT` caps each search and
`COMPANY_DISCOVERY_DAILY_LIMIT` caps total daily use; the starter defaults are
10 and 20 respectively.

External results are saved as inactive shortlist candidates. Job Radar will
not monitor them until you provide and validate a real ATS feed or career-page
URL. The PDL key stays server-side and is never returned to the browser.

## Development

```bash
npm run check
npm run deploy:dry-run
npm run dev
```

See [TECHNICAL_MANUAL.md](TECHNICAL_MANUAL.md) for architecture and operational
details, [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md) for dashboard access
options, [docs/CONTACT_ENRICHMENT.md](docs/CONTACT_ENRICHMENT.md) for contact
research, [SECURITY.md](SECURITY.md) for disclosure guidance, and
[CONTRIBUTING.md](CONTRIBUTING.md) before submitting changes.

## License

MIT
