# spillit-backend

API and background worker for **Spillit** — a daily "who's most likely to…" game for friend groups.

NestJS 12 · Prisma 7 · PostgreSQL 16 · Redis 7 / BullMQ · Socket.IO · zod

## Quick start

```bash
docker compose up -d          # Postgres :5442, Redis :6390, MinIO :9030 (console :9031)
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm start:dev                # http://localhost:4000/v1 — Swagger UI at /docs
pnpm worker:dev               # in a second terminal
```

## Scripts

| Script | What it does |
|---|---|
| `start:dev` / `worker:dev` | API / worker in watch mode |
| `lint`, `typecheck`, `test`, `test:e2e` | checks (e2e needs the docker Postgres) |
| `contracts:build` | writes `contracts/openapi.json` — commit it with every API change |
| `db:migrate`, `db:deploy`, `db:seed`, `db:studio` | Prisma |

## Contracts

`contracts/openapi.json` and `contracts/socket-events.ts` are the contract for `spillit-mobile` and `spillit-dashboard`, which generate their API clients with orval (`pnpm api:generate`). See `../PLAN.md` §13.2.
