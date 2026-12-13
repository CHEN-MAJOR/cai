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
