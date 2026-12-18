# Workspace Guidelines & Rules

## Frontend Architecture (`inbox-frontend`)

Whenever working on UI, design, features, or any frontend changes in `inbox-frontend`, strictly adhere to the established folder structure and guidelines defined in [`inbox-frontend/README.md`](file:///Users/ahmedabbasi/Documents/Ahmed%20Abbasi%20All%20Works/Shopiify%20Management/inbox-frontend/README.md):

### Folder Structure
- `src/app/`: Routes & Next.js App Router only (`auth`, `(app)/tickets`, `(app)/comments`, `(app)/captain`, `customers`, `analytics`, `knowledge`, `automations`, `tasks`, `settings`).
- `src/features/[feature]/`: Feature-driven code (`auth`, `tickets`, `comment-review`, `captain`, `settings`, `profile`, `super-admin`, `my-inbox`, `contacts`, `reports`, `calls`, `campaigns`, `help-center`, `customer`, `shopify`, `ai`, `analytics`, `knowledge`, `automations`, `assignment`, `tasks`, `team`) with isolated `components/`, `hooks/`, and `api.ts`.
- `src/components/`:
  - `ui/`: Primitives & shadcn-style elements.
  - `layout/`: `NavRail`, `TopBar`, `StoreSwitcher`.
  - `common/`: `ChannelBadge`, `Avatar`, `EmptyState`, `ErrorState`.
- `src/lib/`: `api-client.ts`, `socket.ts`, `query-client.ts`, `format.ts`, `constants.ts`.
- `src/providers/`: Context providers (`QueryProvider`, `SocketProvider`, `ThemeProvider`, `AuthProvider`).
- `src/stores/`: Zustand stores for client-only state (active store, filters, drafts).
- `src/types/`: API & data models.
- `src/styles/`: Global styles & theme tokens.

### Rules
1. Never put deep business logic directly inside route files in `src/app/`. Route files must compose feature components.
2. Put domain-specific logic in `src/features/<feature>/` and shared generic utilities/components in `src/components/` or `src/lib/`.
3. Use TanStack Query for server state, Socket.io for live updates, and Zustand for UI state.
4. Support standard currency (`Rs.`) and date formats via `src/lib/format.ts`.
