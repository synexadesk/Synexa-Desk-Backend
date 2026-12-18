# OmniDesk: multi-store Shopify support inbox (Chatwoot-like)

Frontend rules are in @AGENTS.md. Backend details are in `inbox-backend/README.md`. Diagrams of the current system are in `docs/architecture/` (flowchart, DFD, UML). The AI pipeline design is in `~/Downloads/OmniDesk-AI-Pipeline-Flow.html`.

## Project map
| Folder | What it is |
|---|---|
| `inbox-frontend/` | Next.js 15, React 19, Tailwind, zustand, TanStack Query (port 3000) |
| `inbox-backend/nest-service/` | NestJS 11 + Prisma 6 API and Socket.io (port 4000) |
| `inbox-backend/database/` | `migrations/*.sql` (source of truth) and `seeds/` |
| `inbox-backend/ai-service/` | FastAPI + LangGraph Captain AI service (port 8000), called by `modules/captain/` when enabled. |
| `inbox-backend/shopify-app/` | Shopify theme extension (chat widget block) |
| `docs/` | Database docs and architecture diagrams |

## Architecture
**Backend (`nest-service/src`)**
- Every feature is a folder in `modules/` with 4 files: `x.module.ts`, `x.controller.ts`, `x.service.ts`, `x.dto.ts`.
- One global `AuthGuard` checks the login token and the store (`x-tenant-id`). Decorators in `common/decorators.ts`: `@Public`, `@NoStore`, `@AdminOnly`, `@SuperAdminOnly`, `@NeedsPermission`.
- Every query to store data runs inside `db.forTenant(tenantId, tx => …)`. It sets the store so Postgres row-level security (RLS) only returns that store's rows. Work across stores uses SECURITY DEFINER SQL functions (`find_inbox_by_key`, `sla_events_overdue`, …).
- Channels: `modules/channels/adapters/*` has one file per provider with `connect()`, `parse()` and `send()`. `InboundService` saves incoming messages, `OutboundService` sends replies, `ConnectService` saves keys (AES-GCM, `SECRETS_KEY`).
- `TicketEvents` (`common/ticket-events.ts`) announces ticket/message/contact events. Automations, webhooks, and Captain (`modules/captain/`) listen to it.
- **Captain AI flow:** When `AI_SERVICE_URL` and `SERVICE_TOKEN` are set, `CaptainService` checks the L1 gate on `message_created`, builds masked context, and calls `POST {AI_SERVICE_URL}/v1/reply` (`x-service-token`). The Python LangGraph pipeline (`input_guard -> classify -> route -> retrieve -> agent <-> tools -> output_guard -> decide`) returns `replied | drafted | handed_off | resolved | error`, using `/internal/ai/*` for store tools/data so keys never leave Nest. On gate block, AI error, or `handed_off`, `giveTicketToAgents` falls back to normal agent assignment (`pickAgent` + notification).
- `PlatformConfig` reads app keys from Super Admin → Settings first, then `.env`. Files are saved by `FileStorage` (`UPLOAD_DIR`) and opened by signed links.
- No queue yet: replies, webhooks and timers run inside the API process. Redis/BullMQ is in `docker-compose` but not used.

**Frontend (`inbox-frontend/src`)**
- Routes in `app/` only compose components. Logic lives in `features/<feature>/`.
- Each feature has ONE hook file for its backend calls: `features/<feature>/hooks/use<Feature>.ts` (API types + mapper → `useX()` query → `useXActions()` mutations). Screens only call hooks.
- Some features are still demo-only (Captain, Campaigns, Calls, Help Center, Knowledge, Analytics, Tasks, Team, Comments AI rules).

## Commands
Run from the folder shown.
| Task | Command |
|---|---|
| Backend dev server | `cd inbox-backend/nest-service && npm run start:dev` |
| Frontend dev server | `cd inbox-frontend && npm run dev` |
| Type check backend / frontend | `npm run typecheck` / `npx tsc --noEmit -p tsconfig.json` |
| One backend test file | `cd inbox-backend/nest-service && npx jest --config ./test/jest-e2e.json --runInBand --forceExit <name>` |
| AI service dev server | `cd inbox-backend/ai-service && .venv/bin/uvicorn app.main:app --port 8000 --reload` |
| AI service tests / evals | `cd inbox-backend/ai-service && .venv/bin/pytest -v` · `.venv/bin/python -m app.evals.run` |
| Migrate / seed / refresh Prisma | `npm run db:migrate` · `npm run db:seed` · `npm run db:pull` |

There is no ESLint or Prettier. The type check is the code check. The full test suite is `npm run test:e2e` (about 30 minutes).

## Conventions
- **Keep code simple and readable.** Short functions, plain-English comments, no clever tricks.
- Validate request bodies with DTOs (`class-validator`). Use `@IsId()`, not `@IsUUID()` (demo ids are not version-4 UUIDs). Nested DTOs need `@ValidateNested` + `@Type`.
- Change the database only with a new numbered file in `database/migrations/` (next number, never edit one that already ran), then `npm run db:pull`. Do not edit `prisma/schema.prisma` by hand.
- Secrets: never log, print or commit them. The Supabase password lives only in the git-ignored `nest-service/.env`. Never lose `SECRETS_KEY`.
- Tests: Jest e2e against the real database with a fake provider server (`test/fake-provider.ts`). Test data is named `E2E …` / `e2e-…` and removed by `cleanUp()`.
- Frontend: components under `features/<feature>/components/`, composed in `page.tsx`. Follow `AGENTS.md`. Use `src/lib/format.ts` for dates and currency (`Rs.`).
- Do not import code from one feature's components into another; shared hooks are fine.

## How to work (workflow and approvals)
1. **Analyse** the existing code first. Reuse what exists; don't duplicate it.
2. **Plan** in Plan Mode, phase by phase, and **wait for approval** before editing.
3. **Implement** the approved phase only. Never overwrite existing work.
4. **Test:** type check, then the test file of the changed feature, then a browser check for UI.
5. **Review** `git diff` with the user.

**Always ask first:** database migrations or seeds, destructive commands (delete, `git reset`/`clean`/`checkout` over changes), the full e2e suite against Supabase, installing packages, any `git commit` or `git push`. The repo has many uncommitted changes: never discard them.

## Answering style
- Short, simple English. "Just tell" means explain only, no edits.
- Do big jobs step by step in the foreground.
- Documents are local files (HTML/PDF in `~/Downloads` or `docs/`), not claude.ai Artifacts or Docs.
