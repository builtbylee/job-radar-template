# Contact enrichment

Job alerts do not depend on contact enrichment. Get monitoring working first,
then add contacts only if you want outreach support.

## Recommended workflow

1. **Identify the correct leader.** Prefer the global Recruiting or Talent
   Acquisition leader. If the company has no such role, use the CHRO, Chief
   People Officer, or global Head of People. Do not substitute People
   Operations, HR business partners, regional recruiters, or agency partners.
2. **Record evidence.** Save the person's current title, company, LinkedIn URL,
   and a dated source URL. A name without current-role evidence should not enter
   an enrichment queue.
3. **Find the work email.** Add the company email domain and, when available,
   the contact's LinkedIn URL on the employer page. Select a configured provider
   under Contact enrichment and confirm the request. A precise LinkedIn URL
   materially improves identity matching.
4. **Use a targeted fallback.** If the waterfall returns no address, use
   Hunter's Email Finder or Wiza with the already-reviewed identity. Do not
   spend prospecting credits searching for the person and revealing an email in
   one uncontrolled step.
5. **Verify and review.** Accept only work-domain addresses with the same
   identity and current employer. Provider `valid` results may be marked
   `valid`; direct replies or explicit confirmation may be marked
   `user_verified`. Everything else remains `unverified`.
6. **Review through the dashboard.** Every result is quarantined. Compare the
   requested identity with the returned name, title, email, and LinkedIn profile,
   then explicitly accept or reject it. Accepting uses optimistic revision
   checks so a result cannot overwrite a contact edited after the request began.
   Outreach remains disabled until Gmail and the approval workflow have been
   configured and tested with a send-to-self canary.

## Configure a provider

Add only the providers you intend to use. Worker secrets are encrypted by
Cloudflare and their values are never returned by the dashboard.

```bash
npx wrangler secret put HUNTER_API_KEY
npx wrangler secret put WIZA_API_KEY
npx wrangler secret put LUSHA_API_KEY
npx wrangler secret put BETTERCONTACT_API_KEY
npx wrangler secret put FULLENRICH_API_KEY
```

| Provider | Best input | Processing | Email evidence |
| --- | --- | --- | --- |
| Hunter | reviewed name + company domain | immediate | preserves Hunter's explicit verification status |
| Wiza | exact LinkedIn profile | background | preserves Wiza's explicit verification status |
| Lusha | LinkedIn profile, or name + domain | immediate; combined search + reveal can incur two charge types | unverified until separately confirmed |
| BetterContact | LinkedIn profile, or name + domain | background waterfall | preserves the provider's validation status |
| FullEnrich | LinkedIn profile, or name + domain | background waterfall | preserves the provider's validation status |

RocketReach is not built in because a stable, officially documented API
contract and access entitlement could not be verified for the reusable
template. Do not guess its endpoint or automate its website. It can be added
later through the provider adapter once the account supplies official API
documentation.

## Credit and failure controls

- A user confirmation is required before a request is queued.
- `CONTACT_ENRICHMENT_MAX_PER_INVOCATION` limits work per scheduled run; the
  starter default is `1`.
- `CONTACT_ENRICHMENT_DAILY_LIMIT` caps new billable submissions per UTC day;
  the starter default is `10`. Polling an existing asynchronous request does
  not consume this submission allowance.
- Retryable network errors, rate limits, and provider 5xx responses back off.
  Asynchronous jobs stop after five attempts instead of polling indefinitely.
- FullEnrich polling waits at least five minutes between result checks, matching
  its published polling guidance; a public webhook endpoint is intentionally
  avoided so the template does not add another authenticated ingress surface.
- The audit table records outcomes and reported credits, but never provider
  response bodies or API-key values.
- Enrichment is outside job discovery and Telegram delivery, so a provider
  outage cannot delay a job alert.

## Why this is the default

- FullEnrich's waterfall checks multiple sources behind one API and removes the
  need to maintain several vendor integrations.
- Hunter is inexpensive and useful for a known person/domain, but verification
  does not solve identity selection.
- Wiza works best when supplied an exact professional profile. Its minimum API
  credit purchase and low yield on ambiguous identities make it a poor default
  for a new user.
- Lusha prospecting consumed credits inefficiently in this project's testing
  and imposed minimum result-size constraints. It remains optional.
- Direct SMTP probing is not authoritative. Catch-all domains, greylisting,
  anti-abuse controls, and blocked port 25 make results inconsistent. Treat it
  as secondary evidence only; never send a test message without consent.

## Provider adapter contract

The lowest-friction product flow is:

`reviewed identity → waterfall enrichment → verification → human approval`

The built-in integrations share a provider-neutral result:

```text
findWorkEmail({ name, company, domain, linkedInUrl })
  -> { email, provider, status, evidence, creditsUsed }
```

The queue remains inert until the administrator configures a provider secret
and explicitly submits a request. Phone numbers are never requested. New
providers must preserve the same review gate, spend caps, bounded responses,
timeouts, retry rules, and non-secret audit trail.
