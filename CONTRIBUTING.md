# Contributing

## Requirements

- Node.js 22+
- npm 10+
- MySQL 8.4 (Docker Compose is recommended)

## Setup

```bash
npm ci
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
docker compose up -d mysql
npm run prisma:generate
npm run prisma:migrate
npm run dev
```

## Quality Checks

Run these before opening a pull request:

```bash
npm run audit
npm run lint
npm run format:check
npm run typecheck
npm test
npm run test:coverage
npm run build
```

End-to-end tests require MySQL and a running API/web pair:

```bash
npm run test:e2e
```

## Commit Convention

Use Conventional Commits:

- `feat:` new feature
- `fix:` bug fix
- `perf:` performance improvement
- `refactor:` behavior-preserving restructuring
- `test:` tests only
- `docs:` documentation only
- `build:` build or dependency changes
- `chore:` maintenance

## Pull Request Checklist

- [ ] Tests added or updated where behavior changes
- [ ] `lint`, `format:check`, `typecheck`, `test`, and `build` pass
- [ ] No secrets or `.env` files committed
- [ ] Database changes include a Prisma migration
- [ ] User-facing changes are documented
