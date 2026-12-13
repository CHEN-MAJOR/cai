# Security Policy

## Supported Versions

Security fixes are applied to the latest `main` branch.

## Reporting a Vulnerability

Please do not open a public issue for security problems.

Report vulnerabilities privately to the maintainers with:

- affected version or commit
- reproduction steps
- impact assessment
- suggested fix, if available

We aim to acknowledge reports within 72 hours and provide a remediation plan within 7 days.

## Operational Notes

- Never commit `.env` files or API keys.
- Use HTTPS and set `AUTH_COOKIE_SECURE=true` in production.
- Keep `TRUST_PROXY` disabled unless the API is behind a trusted reverse proxy.
- Run `npm audit` regularly and review Dependabot pull requests.
- Database and upload backups should be tested, not just created.

## Dependency Audit Baseline

CI runs `npm run audit` with `audit-ci`. Two advisories are currently allowlisted because they only affect the Prisma CLI toolchain and have no production runtime exposure:

- `GHSA-7589-6fvf-x4pw` (`effect`)
- `GHSA-ggr8-5vv4-36mx` (`deepmerge-ts`)

Reviewed on 2026-12-14. Remove the allowlist once Prisma is upgraded to a fixed major version.
