# Admin API — shared rules for Faza 4 backend work

Read first: `spillit-backend/CLAUDE.md`, `spillit-backend/AGENTS.md`, `../PLAN.md` §10 (dashboard) + the sections your area touches.

## Already built (use it, don't rewrite)
- `src/admin/core/admin-auth.ts`: `@Admin(...roles)` on a controller (skips the app AuthGuard, requires an admin token; OWNER always passes), `@AdminRoles(...)` per route, `@CurrentAdmin()` → `{ adminId, email, role }`, `@AdminTag('<area>')` (OpenAPI tag `admin-<area>`), `FINANCE_ROLES` (OWNER, ADMIN — only they see money).
- `src/admin/core/audit.service.ts`: `AuditService.log(adminId, action, entity, entityId, diff?, tx?)` — call it for EVERY admin write (action like `user.ban`, `pack.update`, `coins.adjust`).
- `AdminCoreModule` is global (AdminGuard, AdminTokens, AuditService injectable anywhere).
- Economy services (`src/economy/`, export from `EconomyModule`): `CoinsService.apply(tx, {...reason: 'ADMIN_ADJUSTMENT', idempotencyKey})` + `notify`, `PremiumService.grantProfile/grantGroup/revoke`, `PackGrantService.assertAvailable/grant/announce` (paidWith `FREE`/`PROMO`).
- `PushQueue.enqueue({ kind, userIds, vars, data })` — push kinds already added: `supportReply`, `broadcast` (vars: `group` = title, `text` = body).
- `RealtimeEmitter.toUser(userId, 'support:reply', { ticketId, messageId })` (event already in `src/realtime/socket-events.ts`).
- Error codes available (`src/common/errors.ts`): NOT_FOUND, FORBIDDEN_ROLE, INVALID_CHOICE, ALREADY_EXISTS, INVALID_STATE, IMPORT_INVALID, USER_BANNED, RATE_LIMITED, … **Do not edit `errors.ts`, `push.messages.ts`, `socket-events.ts`, `prisma/schema.prisma`, `app.module.ts` or `src/admin/admin.module.ts`** — other developers work in parallel. If you truly need a schema change or a new error code, stop and report it instead of adding it.

## Conventions
- Your code lives ONLY in your folder(s) under `src/admin/<area>/` (module file already exists as a stub — fill it: controllers, services, `*.schemas.ts`) plus your own e2e test file `test/admin-<area>.e2e-spec.ts`. Routes under `/v1/admin/...` (controller path `admin/...`).
- Zod DTOs with `.meta({ id: 'Admin…' })` (prefix every schema id with `Admin` to avoid clashes with app schemas), operationIds prefixed `admin` (e.g. `adminListUsers`) — they become orval hook names in the dashboard, keep them stable.
- Query schemas WITHOUT `.meta({id})`. Lists: cursor pagination (`before` id + `limit`, return `nextCursor`) or `page`/`pageSize` + `total` for tables — pick `page/pageSize/total` for dashboard tables (TanStack Table), with `q` search and filters, `sort`.
- Money (purchases, revenue, priceUsd) only for `FINANCE_ROLES`; SUPPORT must not see finances.
- Coins/premium/packs change only through the economy services inside a transaction, with an `AuditService` entry.
- Tests: write focused e2e tests (`test/helpers.ts` has `createTestApp`, `signUp`, `api`). Create an admin in the test with `hashPassword` from `src/admin/core/password.ts` and log in via `POST /v1/admin/auth/login` (see `test/admin-core.e2e-spec.ts`). Clean up what you create. Run only your file: `pnpm exec vitest run --config ./vitest.config.e2e.ts test/admin-<area>.e2e-spec.ts` (Docker Postgres/Redis are running).
- Run `pnpm typecheck` and `pnpm lint` (fix only your files). **Do NOT run `pnpm contracts:build`** (another step does it after everyone finishes). Don't commit/stage anything. Don't touch other repos.
