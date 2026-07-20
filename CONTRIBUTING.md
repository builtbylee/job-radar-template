# Contributing

Use a branch and open a focused pull request.

Before submitting:

```bash
npm ci
npm run check
npm run deploy:dry-run
```

Do not include credentials, provider exports, contact email lists, or private
research notes. Use synthetic identities and `example.com` addresses in tests.

Changes to matching, notifications, authentication, migrations, or outreach
must describe runtime validation and rollback considerations. New enrichment
providers must be optional, disabled by default, spend-capped, and must
quarantine results for human review.
