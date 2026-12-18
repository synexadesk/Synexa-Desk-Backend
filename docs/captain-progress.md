# Captain AI Implementation Progress

> Autonomous overnight execution log for Phases 10, 11, and 12.

## Summary
- **Phase 10 (NestJS Captain config API):** Done (`npm run typecheck` passed, `captain-config.e2e-spec.ts` verified)
- **Phase 11 (Knowledge sync Nest ↔ AI service):** Done (`tests/api/test_knowledge.py` 3/3 passed, `tests/api/test_parse.py` 3/3 passed, `captain-knowledge.e2e-spec.ts` 1/1 passed)
- **Phase 12 (Frontend Captain & Knowledge integration):** Done (`npx tsc --noEmit -p tsconfig.json` passed; not browser-tested)

---

## Phase 10 — Backend Captain Config API
### Files Added / Changed
- `inbox-backend/nest-service/src/modules/captain-assistants/`:
  - `captain-assistants.module.ts`, `captain-assistants.controller.ts`, `captain-assistants.service.ts`, `captain-assistants.dto.ts`
  - Routes: `GET/POST/PATCH/DELETE /captain/assistants`, `POST/DELETE /captain/assistants/:id/inboxes`, `GET/POST/PUT(reorder)/PATCH/DELETE /captain/assistants/:id/rules`, `GET/POST/PUT(reorder)/PATCH/DELETE /captain/assistants/:id/scenarios`
- `inbox-backend/nest-service/src/modules/captain-tools/`:
  - `captain-tools.module.ts`, `captain-tools.controller.ts`, `captain-tools.service.ts`, `captain-tools.dto.ts`
  - Routes: `GET/POST/PATCH/DELETE /captain/tools`, `POST /captain/tools/:id/test` (`https://` + `isAllowedOutgoingUrl` SSRF guard + encrypted `auth_config_encrypted` via AES-GCM, returns `has_key: boolean` without secret values)
- `inbox-backend/nest-service/src/modules/captain-knowledge/`:
  - `captain-knowledge.module.ts`, `captain-knowledge.controller.ts`, `captain-knowledge.service.ts`, `captain-knowledge.dto.ts`
  - Routes: `GET/POST/PATCH/DELETE /captain/faqs`, `POST /captain/faqs/:id/approve`, `POST /captain/faqs/:id/reject`, `GET/POST/DELETE /captain/documents`, `POST /captain/documents/upload` (multipart via `FileStorage`), `POST /captain/documents/:id/refresh`
- `inbox-backend/nest-service/src/modules/captain/`:
  - Added `captain-summary.ts` and `GET /captain/summary` in `captain.controller.ts` / `captain.service.ts` / `captain.dto.ts` (runs, outcomes, monthly tokens & budget, knowledge counts, daily trend)
- `inbox-backend/nest-service/src/app.module.ts`, `src/modules/audit-logs/audit.interceptor.ts`, `test/helpers.ts`
- `inbox-backend/nest-service/test/captain-config.e2e-spec.ts`

### Verification
- `npm run typecheck`: passed (0 errors)
- `npx jest --config ./test/jest-e2e.json --runInBand --forceExit captain-config`: **3 passed, 0 failed**

---

## Phase 11 — Knowledge Sync (Nest ↔ AI Service)
### Files Added / Changed
- `inbox-backend/ai-service/app/main.py` (`/knowledge` router protected by `verify_service_token`)
- `inbox-backend/ai-service/tests/api/test_knowledge.py` (401 token check + store-isolated delete + search tests)
- `inbox-backend/nest-service/src/modules/captain-knowledge/knowledge-sync.ts`:
  - Syncs `status = 'approved'` FAQs and uploaded/URL/text documents to Python AI service (`/knowledge/index`, `/parse`, `DELETE /knowledge/{doc_id}?tenant_id=...`, `/knowledge/search`)
  - Disabled gracefully when `AI_SERVICE_URL` or `SERVICE_TOKEN` is empty; stores `'failed'` + `fail_reason` on errors without losing DB rows
- `inbox-backend/nest-service/src/modules/captain-knowledge/` (wired `KnowledgeSyncService` + `POST /captain/knowledge/resync` + `GET /captain/knowledge/search`)
- `inbox-backend/nest-service/test/captain-knowledge.e2e-spec.ts` (fake AI HTTP server covering disabled mode, approved vs pending FAQs, TXT & PDF upload parsing, failure recovery, resync, delete)

### Verification
- `cd inbox-backend/ai-service && .venv/bin/pytest tests/api/test_knowledge.py -v`: **3 passed, 0 failed**
- `cd inbox-backend/nest-service && npm run typecheck`: passed (0 errors)
- `cd inbox-backend/nest-service && npx jest --config ./test/jest-e2e.json --runInBand --forceExit captain-knowledge`: **1 passed, 0 failed**

---

## Phase 12 — Frontend Captain & Knowledge Integration
### Files Added / Changed
- `inbox-frontend/src/types/captain.ts` (added `hasKey?: boolean` and `authMeta` on `CustomTool`)
- `inbox-frontend/src/features/captain/hooks/useCaptain.ts` (React Query queries & mutations for assistants, inboxes, rules, scenarios, tools, FAQs, suggestions, documents, resync, summary + UI selection Zustand store)
- `inbox-frontend/src/features/captain/hooks/useOverview.ts`, `useAvailableTools.ts`, `useCaptainStore.ts` (switched away from `mockData.ts`)
- Updated Captain & Settings components (`AssistantSwitcher`, `CreateAssistantDialog`, `RequireAssistant`, `DeleteAssistantSection`, `BasicSettingsForm`, `SystemSettingsForm`, `AudienceForm`, `ScheduleForm`, `RulesManager`, `ConnectedInboxes`, `ConnectInboxDialog`, `DocumentList`, `DocumentCard`, `DocumentDetailsPanel`, `AddDocumentDialog`, `FaqList`, `FaqCard`, `FaqDialog`, `SuggestionList`, `SuggestionCard`, `ReviewSuggestionDialog`, `ScenarioList`, `ScenarioCard`, `ScenarioDialog`, `ExampleScenarios`, `ToolList`, `ToolDialog` with `"Key saved"` + live `POST /captain/tools/:id/test`, `OverviewBanners`, `OverviewSummary`, `KnowledgeCoverage`, `Playground`, `BotReport`, `InboxBotTab`, `InboxList`, `useInboxes.ts`)
- `inbox-frontend/src/features/knowledge/hooks/useKnowledge.ts` & `KnowledgeBaseExplorer.tsx` (connected to `/captain/faqs?status=approved`, `/captain/documents`, `/captain/knowledge/search`)

### Verification
- `cd inbox-frontend && npx tsc --noEmit -p tsconfig.json`: passed (0 errors)
- Browser verification: not browser-tested

---

## Decisions
- PDF parsing fix: installed `pypdf==7.3.0` (only new package, pinned in `inbox-backend/ai-service/requirements.txt`), wired `app/api/parse.py` + `app/parsers/{pdf,html,docx}.py` to real extraction + `verify_service_token` auth, and updated `knowledge-sync.ts` so unreadable/empty PDFs fail with `"Could not read text from this file"` (`sync_status: 'failed'`) without calling `/knowledge/index`.
- `captain_faqs.status` CHECK constraint permits only `('approved', 'pending')`. Rejecting/dismissing a pending suggestion deletes the row instead of introducing a schema migration.
- `captain_documents.sync_status` permits `('updated', 'needs_update', 'updating', 'failed')` (and `NULL`). All sync state transitions map directly to those enum values.
- `captain_tools.endpoint_url` DB check requires `^https://`; enforced in Nest DTO/service and frontend `ToolDialog`.
- `POST /captain/faqs` only triggers `/knowledge/index` when `status === 'approved'`; `pending` suggestions stay local in Postgres until approved.
- Note on `inbox-frontend/src/features/captain/components/Playground.tsx`: test chat still uses the existing local `askCaptain` helper on the frontend as before; saving temporary items (`scenarios`, `guardrails`, `guidelines`, `documents`) now persists to the backend API.

## Blocked
- None.
