# Dashboard authentication

Cloudflare Access is **not required** for scheduled job checks or Telegram
alerts. It is required by the included dashboard because the Worker verifies
the Access JWT before serving pages or accepting catalog edits.

## Recommended: Cloudflare Access

Create one self-hosted Access application covering:

- `/dashboard`
- `/dashboard/*`

Allow only your email address or a small approved group. Cloudflare's one-time
PIN login is the lowest-friction option because it does not require a separate
Google or GitHub OAuth application. Google, GitHub, an organizational identity
provider, or Cloudflare account identity can also be used.

Set these non-secret variables in `wrangler.jsonc`:

- `DASHBOARD_ALLOWED_EMAIL`
- `CF_ACCESS_TEAM_DOMAIN`
- `CF_ACCESS_AUD`

The Worker fails closed if they are absent or invalid.

## Alternatives

1. **No web dashboard.** Leave Access placeholders unchanged and manage the
   starter catalog in `src/companies.ts`. Scheduled monitoring and Telegram
   still work. This has the smallest attack surface.
2. **Direct application authentication.** Replace `src/dashboard/auth.ts` with
   an OAuth/OIDC or passwordless session implementation. This avoids a
   Cloudflare Access application but adds session storage, callback handling,
   account recovery, rate limiting, and more security responsibility.
3. **Shared admin password.** Technically possible using a Worker secret and
   secure session cookie, but not recommended. It lacks identity-level audit
   history and requires brute-force protection and password recovery.

Do not expose the editable dashboard publicly or bypass authentication for its
mutation API.
