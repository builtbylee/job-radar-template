# Security

Do not commit API keys, bot tokens, OAuth credentials, refresh tokens, session
cookies, exports containing personal email addresses, or Cloudflare API tokens.

Store runtime credentials with `wrangler secret put`. Keep outreach disabled
until a send-to-self canary has passed. Report security issues privately to the
repository owner rather than opening a public issue containing sensitive data.

Do not commit a real contact database to a public fork. The template intentionally
ships without named recruiting leaders or person-specific email addresses.

Dashboard-entered career URLs are restricted to public HTTPS hosts and block the
configured Worker hostname. Cloudflare Workers materially limits private-network
SSRF exposure, but if you port this project off Workers, add DNS resolution that
rejects private, loopback, and link-local address ranges after redirects.
