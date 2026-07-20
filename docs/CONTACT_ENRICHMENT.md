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
3. **Find the work email.** Start with a waterfall provider such as FullEnrich
   using name, company domain, and LinkedIn URL. A precise LinkedIn URL materially
   improves identity matching.
4. **Use a targeted fallback.** If the waterfall returns no address, use
   Hunter's Email Finder or Wiza with the already-reviewed identity. Do not
   spend prospecting credits searching for the person and revealing an email in
   one uncontrolled step.
5. **Verify and review.** Accept only work-domain addresses with the same
   identity and current employer. Provider `valid` results may be marked
   `valid`; direct replies or explicit confirmation may be marked
   `user_verified`. Everything else remains `unverified`.
6. **Import through the dashboard.** Add the approved address to the employer's
   primary or secondary contact. Outreach remains disabled until Gmail and the
   approval workflow have been configured and tested with a send-to-self
   canary.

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

## Smoothest future integration

The lowest-friction product flow is:

`reviewed identity → waterfall enrichment → verification → human approval`

Implement it behind a provider-neutral adapter:

```text
findWorkEmail({ name, company, domain, linkedInUrl })
  -> { email, provider, status, evidence, creditsUsed }
```

Keep the queue disabled by default, cap spend, never request phone numbers, and
quarantine every result until the name, title, employer, and work domain match.
This makes FullEnrich, BetterContact, Hunter, or Wiza replaceable without
changing Job Radar's core.
