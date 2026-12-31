# OmniDesk Backend

The server side of OmniDesk (multi-store customer support inbox).

| Folder | What it is | Language |
|---|---|---|
| `nest-service/` | The main API: login, stores, tickets, contacts, settings | NestJS (TypeScript) + Prisma |
| `ai-service/` | Captain (AI replies, classification, knowledge) — called by the API | Python (FastAPI) |
| `database/` | The database: `migrations/` (tables) and `seeds/` (demo data), plain SQL | PostgreSQL (Supabase) |
| `shopify-app/` | The small Shopify app: turns the chat widget on in a shop's theme + order webhooks | Shopify CLI |

One database holds **all stores** (multi-tenant). Every row has a `tenant_id`, and Postgres
**Row Level Security** makes sure a request only ever sees the rows of its own store.

---

## 1. Run it (first time)

You need **Node 20+** and a **Supabase** project.

```bash
cd nest-service
cp .env.example .env        # then fill in your Supabase details (see the comments in the file)
npm install
npm run db:migrate          # creates the 67 tables, the omnidesk_app user and the safety rules
npm run db:seed             # demo stores, agents, tickets (optional)
npm run start:dev           # API on http://localhost:4000
```

Check it works: open http://localhost:4000/health → `{"status":"ok","database":"ok"}`

Try the chat widget: open **http://localhost:4000/widget-demo.html**, write a message → it becomes a ticket in the
"Website chat widget" inbox. Reply to that ticket through the API → the reply appears in the widget instantly.

**Demo logins** (password `password123` for everyone):

| Email | Store(s) | Role |
|---|---|---|
| alex@abcfashion.pk | ABC Fashion + Acme Retail | administrator |
| ali@abcfashion.pk | ABC Fashion | agent |
| omar@acmeretail.com | Acme Retail | administrator |

From the `inbox-backend` folder you can also use the short commands: `make migrate`, `make seed`, `make api`, `make test`.

---

## 2. How a request works

```
Browser ──► AuthGuard ──► Controller ──► Service ──► db.forTenant(storeId) ──► Postgres
            (token +       (URL +         (the         (opens a transaction and   (RLS shows only
             store)         checks)        logic)       sets the store id)          this store's rows)
```

1. The frontend sends two headers:
   `Authorization: Bearer <access_token>` (who you are) and `x-tenant-id: <store id>` (which store).
2. **AuthGuard** (`src/common/auth.guard.ts`) checks the login and that you work in that store.
3. The **controller** matches the URL and validates the body with a **DTO** (wrong fields → 400).
4. The **service** does the work inside `db.forTenant(store.tenantId, tx => …)`.
   Inside it, other stores' rows simply don't exist — even if there is a bug in our code.

The API connects to Postgres as `omnidesk_app`, a user that **cannot** skip these rules
(the server refuses to start if it could).

---

## 3. Folder guide (`nest-service/src`)

```
src/
├── main.ts                      starts the server
├── app-setup.ts                 CORS, body size, public/ files (shared with the tests)
├── app.module.ts                lists every module
├── config/env.ts                reads .env
├── database/                    DatabaseService = Prisma + forTenant()
├── common/                      shared pieces
│   ├── auth.guard.ts            login + store check for every route
│   ├── decorators.ts            @Public @NoStore @AdminOnly @CurrentUser @Store
│   ├── database-error.filter.ts database errors → clear 400 / 404 / 409 answers
│   ├── pagination.ts            ?page=1&per_page=25 → { data, meta }
│   ├── same-store.ts            "is this id really from my store?" check
│   ├── is-id.ts                 @IsId() validation rule
│   ├── access.service.ts        "who is this + which store" (used by HTTP and sockets)
│   ├── security.ts              passwords, tokens, secrets encryption, webhook signatures
│   ├── totp.ts                  two-factor codes (the 6 digits in Google Authenticator)
│   ├── business-hours.ts        "is the team working now?" + "add N working minutes" (widget, SLA)
│   ├── ticket-events.ts         "something happened to a ticket" → automations listen
│   ├── platform-config.ts       app keys: Super Admin → Settings first, then .env (Meta, Shopify, Google, Microsoft…)
│   ├── file-storage.ts          attachments on disk (UPLOAD_DIR) + signed links that work for 7 days
│   ├── signed-state.ts          the signed "state" of a sign-in with Google / Microsoft / TikTok (15 minutes)
│   ├── public-url.ts            "is this webhook address https:// and on the public internet?"
│   ├── rate-limit.ts            "at most N per minute" (widget spam)
│   └── values.ts                allowed values (ticket statuses, channels…)
└── modules/                     one folder per feature
    ├── health/   auth/   account/   agents/   teams/
    ├── mail/                    OmniDesk's own emails over SMTP (invite, reset password, notifications)
    ├── notifications/           My Inbox: notify() + the list (follows each person's settings)
    ├── profile/                 Profile settings: preferences, password, sessions, 2FA, API token
    ├── sla/                     Settings → SLA policies + each ticket's SLA clock (met / missed)
    ├── csat/                    "How did we do?" survey after solving + the public survey page's API
    ├── timers/                  every minute: SLA misses, auto-resolve (TIMER_SECONDS, 0 = off)
    ├── custom-attributes/       Settings → Custom attributes (+ "required before solving")
    ├── automations/             Settings → Automation rules + the ticket actions runner (macros use it too)
    ├── macros/                  Macros (one-click actions on a ticket)
    ├── custom-roles/            Settings → Custom roles (checked on every request: auth.guard + tickets/ticket-scope.ts)
    ├── assignment-policies/     Settings → Agent assignment (round robin / balanced, capacity)
    ├── audit-logs/              Settings → Audit logs (an interceptor writes admins' settings changes)
    ├── templates/               Settings → Templates (WhatsApp: submit to Meta, sync status, send)
    ├── companies/               Contacts → Companies (a work email joins its company by domain)
    ├── segments/                Contacts → Segments (saved filters: label, city, company)
    ├── reports/                 Reports: overview, conversations, agents/labels/inbox/team, CSAT, SLA (counted in SQL)
    ├── comments/                Comment to review: Instagram / Facebook post comments (webhook in; reply, hide, delete on the platform)
    ├── inboxes/  labels/ canned-responses/  contacts/
    ├── tickets/                 tickets + messages (with files) + AI drafts + auto-resolve
    ├── files/                   GET /files/:token — opens an attachment by its signed link
    ├── integrations/            Settings → Integrations: webhooks (signed events to the store's server) + dashboard apps
    │
    ├── channels/                the bridge to WhatsApp, Instagram, Messenger, Email, SMS, Telegram, LINE, TikTok, your own app (API)
    │   ├── adapters/            ONE small file per provider: connect() · parse() · send()
    │   ├── inbound.service.ts   customer message → customer + ticket + message (+ live event, greeting / away message, keeps their files)
    │   ├── incoming-files.ts    downloads a customer's file from the provider (WhatsApp media, Meta, Twilio, email)
    │   ├── outbound.service.ts  agent reply → the customer's channel → "sent" / "failed"
    │   ├── connect.service.ts   Settings → Inboxes → Connect (keys saved encrypted)
    │   ├── email-sign-in.*      Gmail / Outlook: "Sign in with Google / Microsoft" (OAuth; IMAP + SMTP log in with a token)
    │   └── tiktok.*             TikTok: "Sign in with TikTok" + keeping its 1-day access token fresh
    ├── webhooks/                the public URLs providers call (+ reading email over IMAP)
    ├── widget/                  public API + socket for the website / Shopify chat widget
    ├── shopify/                 install the Shopify app; order panel + order actions (orders are read live from Shopify, no copy kept)
    ├── captain/                 L1 gate on message_created, calls AI service /v1/reply, handles outcomes + captain_runs
    ├── internal-ai/             /internal/ai/* routes called by AI service (x-service-token only)
    └── realtime/                Socket.io: live updates for agents
public/widget.js                 the chat widget a shop adds to its website
public/widget-demo.html          a pretend shop page to try the widget
```

Every feature folder has the same 4 files (`tickets/` has two of each: tickets + messages;
`health/` is so small it is one file):

| File | Job |
|---|---|
| `x.module.ts` | connects the controller and service |
| `x.controller.ts` | the URLs (GET / POST / PATCH / DELETE) |
| `x.service.ts` | the logic and database work |
| `x.dto.ts` | what the request body may contain (validation) |

**Add a new feature:** copy the `labels/` folder, rename it, change the table name in the service,
add the module to `app.module.ts`. That's it.

---

## 4. API list

All routes except login/refresh/health need the `Authorization` header; store routes also need `x-tenant-id`.
🔒 = administrators only.

| Area | Routes |
|---|---|
| Login | `POST /auth/login` (`code` too when 2FA is on; without it the answer is `{ mfa_required: true }`) · `POST /auth/refresh` · `POST /auth/logout` · `GET /auth/me` |
| Email links | `POST /auth/signup` · `POST /auth/forgot-password` · `POST /auth/reset-password` · `GET /auth/invite?token=` · `POST /auth/accept-invite` · `POST /agents/:id/resend-invite` 🔒 |
| My Inbox | `GET /notifications?status=unread` · `PATCH /:id` `{ read }` · `POST /read-all` · `POST /:id/snooze` `{ until }` · `POST /delete-read` · `DELETE /:id` |
| Profile (no store header) | `GET`/`PATCH /profile` · `POST /profile/password` · `GET /profile/sessions` · `DELETE /profile/sessions/:id` · `POST /profile/sessions/end-others` · `POST /profile/mfa/setup\|enable\|disable` · `POST /profile/access-token` |
| Profile (per store) | `GET`/`PUT /profile/notification-settings` |
| Account | `GET /account` · `PATCH /account` 🔒 |
| Agents | `GET /agents` · `POST /agents` 🔒 (invite) · `PATCH /agents/me` (my status) · `PATCH /agents/:id` 🔒 · `DELETE /agents/:id` 🔒 |
| Teams | `GET /teams` · `POST` 🔒 · `PATCH /:id` 🔒 · `PUT /:id/members` 🔒 · `DELETE /:id` 🔒 |
| Inboxes | `GET /inboxes` · `GET /:id` · `POST` 🔒 · `PATCH /:id` 🔒 · `DELETE /:id` 🔒 |
| Labels | `GET /labels` · `POST` 🔒 · `PATCH /:id` 🔒 · `DELETE /:id` 🔒 |
| Canned responses | `GET /canned-responses?search=` · `POST` 🔒 · `PATCH /:id` 🔒 · `DELETE /:id` 🔒 |
| Contacts | `GET /contacts?search=&label=&city=&company_id=&segment_id=&page=` · `GET /:id` · `POST` · `PATCH /:id` · `DELETE /:id` 🔒 · `PUT /:id/labels` · `POST /:id/notes` · `DELETE /:id/notes/:noteId` |
| Contacts extras | `GET /contacts/active` (website chat open now) · `POST /contacts/import { file_name, rows }` · `GET /contacts/imports` · `POST /contacts/:id/merge { other_contact_id }` |
| Reports (admins, or a role with "See reports") | `GET /reports/overview` · `GET /reports/conversations?from=&to=&group_by=day\|week\|month` · `GET /reports/breakdown?by=agent\|label\|inbox\|team&from=&to=` · `GET /reports/csat?from=&to=` · `GET /reports/sla?from=&to=` |
| Comments (no AI yet) | `GET /comment-review/comments?platforms=&statuses=&assignee=&search=` · `GET /comment-review/comments/:id` · `POST /comment-review/comments/:id/actions { type: reply\|assign\|hide\|delete\|ignore\|resolve\|restore }` · `POST /comment-review/comments/bulk` · `POST /comment-review/comments/:id/notes` · `GET /comment-review/meta` · `GET /comment-review/audit` |
| Companies / Segments | `GET/POST /companies` · `GET/PATCH /companies/:id` · `DELETE /companies/:id` 🔒 · `GET/POST /segments` · `DELETE /segments/:id` |
| Tickets | `GET /tickets?view=mine\|unassigned\|all&status=open,pending&inbox_id=&team_id=&label=&search=` (search also looks inside messages) · `GET /:id` · `POST` · `PATCH /:id` · `DELETE /:id` 🔒 · `PUT /:id/labels` |
| Custom attributes | `GET /custom-attributes?applies_to=contact\|ticket` · `POST` 🔒 · `PATCH /:id` 🔒 · `DELETE /:id` 🔒 |
| Automation | `GET /automations` 🔒 · `POST` 🔒 `{ name, event_name, match, conditions, actions }` · `PATCH /:id` 🔒 · `DELETE /:id` 🔒 |
| Macros | `GET /macros` · `POST` · `PATCH /:id` · `DELETE /:id` (public ones 🔒) · `POST /macros/:id/run { ticket_id }` |
| Custom roles | `GET/POST /custom-roles` 🔒 · `PATCH/DELETE /custom-roles/:id` 🔒 · give one: `PATCH /agents/:id { custom_role_id }` 🔒 |
| Agent assignment | `GET/POST /assignment-policies` 🔒 · `PATCH/DELETE /assignment-policies/:id` 🔒 |
| Inbox agents + hours | `PATCH /inboxes/:id { member_ids, business_hours: [{ day_of_week, is_open, opens_at, closes_at }] }` 🔒 |
| Audit logs / SSO | `GET /audit-logs` 🔒 · `GET/PUT /account/sso` 🔒 (saved; the SAML login itself is not built yet) |
| WhatsApp templates | `GET /templates?inbox_id=` · `POST /templates` 🔒 · `POST /templates/sync` 🔒 · `DELETE /templates/:id` 🔒 · send: `POST /tickets/:id/messages/template { template_id, params }` |
| SLA | `GET /sla-policies` · `POST` 🔒 · `PATCH /:id` 🔒 · `DELETE /:id` 🔒 · give a ticket a policy: `PATCH /tickets/:id { sla_policy_id }` |
| CSAT (public) | `GET /csat/:token` · `POST /csat/:token { rating: 1-5, comment? }` (the link is sent when a ticket is solved, if the inbox has CSAT on) |
| Messages | `GET /tickets/:id/messages` (each file has a signed `url`) · `POST /tickets/:id/messages` (`kind`: `outgoing` reply or `note`) · `POST /tickets/:id/messages/file` (multipart: `file`, `kind`, `content?`; size limit = Super Admin `MAXIMUM_FILE_UPLOAD_SIZE` MB, default 25) |
| AI review | `POST /tickets/:id/drafts/:messageId/send` (`content` optional = edited text) · `POST /tickets/:id/drafts/:messageId/discard` |
| Connect a channel | `POST /inboxes/:id/connect` 🔒 `{ credentials }` (the API channel answers `shown_once.api_key` — only this once) · `POST /inboxes/:id/disconnect` 🔒 · `GET`/`PUT /inboxes/:id/email-settings` 🔒 · `POST /inboxes/:id/email-sign-in/google\|microsoft` 🔒 → `{ url }` |
| Failed reply | `POST /tickets/:id/messages/:messageId/retry` |
| Shopify | `POST /shopify/connect` 🔒 `{ shop }` → `install_url` · `GET /shopify/callback` · `GET /shopify/orders?contact_id=` |
| TikTok | `POST /inboxes/:id/tiktok-sign-in` 🔒 → `{ url }` (TikTok's sign-in page) |
| Integrations → Webhooks | `GET/POST /integrations/webhooks` 🔒 `{ url, events: [ticket_created, ticket_updated, ticket_solved, message_created, contact_created] }` · `PATCH/DELETE /:id` 🔒 · `POST /:id/test` 🔒 → `{ result: "200 OK" }` |
| Integrations → Dashboard apps | `GET /integrations/dashboard-apps` (everyone) · `POST` 🔒 `{ name, url }` · `PATCH/DELETE /:id` 🔒 |

**Super Admin** (only users with `is_super_admin`, no store header; same sections as Chatwoot's `/super_admin`):

| Section | Routes |
|---|---|
| Dashboard | `GET /super-admin/dashboard` (accounts, users, inboxes, tickets + tickets per day) |
| Accounts | `GET/POST /super-admin/accounts` · `GET/PATCH/DELETE /:id` (plan, status, features) · `POST /:id/users` · `DELETE /:id/users/:memberId` |
| Users | `GET/POST /super-admin/users` · `GET/PATCH/DELETE /:id` · `POST /:id/impersonate` ("Log in as") · `POST /:id/revoke-sessions` |
| Agent Bots / Platform Apps | `GET/POST /super-admin/agent-bots` and `/platform-apps` · `PATCH/DELETE /:id` · `POST /:id/token` (token shown once) |
| Settings | `GET /super-admin/settings` · `PUT /super-admin/settings/:page` (secrets encrypted, never sent back) |
| Monitor | `GET /super-admin/monitor/health` · `GET /super-admin/monitor/diagnostics?email=` |

Across all stores the API uses a few `sa_*` database functions (migration 005); one store's details still run inside `forTenant()`.

**Public, no login** (checked with a signature or a token instead):

| Who calls | Routes |
|---|---|
| Meta (WhatsApp, Instagram, Messenger) | `GET` + `POST /webhooks/whatsapp`, `GET` + `POST /webhooks/meta` (signature `X-Hub-Signature-256`) |
| Telegram | `POST /webhooks/telegram/:botId` (header `X-Telegram-Bot-Api-Secret-Token`) |
| Twilio (SMS) | `POST /webhooks/twilio` (signature `X-Twilio-Signature`) |
| LINE | `POST /webhooks/line` (signature `X-Line-Signature`) |
| Your own app (API channel) | `POST /webhooks/api/:inboxKey` `{ source_id, text, name?, email?, phone?, external_id? }` (header `x-api-key`) |
| Google / Microsoft | `GET /oauth/email/callback?code=&state=` (the signed `state` says which inbox) → back to the inbox's settings page |
| TikTok | `POST /webhooks/tiktok` (one address for all TikTok accounts; signature `Tiktok-Signature: t=…,s=…`) · `GET /oauth/tiktok/callback?code=&state=` |
| Anyone with the link | `GET /files/:token` (a signed link from a message; works for 7 days; only pictures, video, audio and PDF open in the browser — everything else downloads) |
| Your email service | `POST /webhooks/email` `{ raw, to? }` (header `x-synexadesk-secret`) |
| Shopify | `POST /webhooks/shopify` (signature `X-Shopify-Hmac-Sha256`) |
| The chat widget | `GET /widget/config?token=` · `POST /widget/sessions` · `POST /widget/messages` · `GET /widget/messages?after=` (header `x-visitor-token`) |

**Live updates (Socket.io)**

```js
// Agents (the OmniDesk app)
const socket = io('http://localhost:4000', { auth: { token: accessToken, store: storeId } });
socket.emit('ticket.join', { ticket_id });           // when a ticket is opened
socket.on('message.created', (m) => …);              // new message (store + open ticket)
socket.on('message.updated', (m) => …);              // sent / delivered / read / failed
socket.on('ticket.created' | 'ticket.updated', (t) => …);
socket.on('notification.created', (n) => …);         // 🔔 for me

// The widget (website visitor) — done for you by public/widget.js
io('http://localhost:4000/widget', { auth: { token: widgetToken, visitor_token } });
```

Lists that can grow return `{ data: [...], meta: { page, per_page, total } }`.
JSON field names are the same as the database columns (`snake_case`).

Example:

```bash
curl -X POST http://localhost:4000/auth/login -H 'content-type: application/json' \
     -d '{"email":"alex@abcfashion.pk","password":"password123"}'

curl http://localhost:4000/tickets?view=mine \
     -H 'authorization: Bearer <access_token>' \
     -H 'x-tenant-id: 11111111-1111-1111-1111-111111111111'
```

---

## 5. Channels: how to connect each one

A message comes **in** by webhook (or IMAP for email) → `InboundService` makes the customer + ticket + message →
agents see it live. A reply goes **out** right away through the channel's adapter → `sent` or `failed` (with the reason).
There is **no queue yet**: the work happens inside the request. If a webhook fails we answer 500 and the provider sends
it again. Every event is handled **once** (`webhook_events`), even when providers send it twice.

**On a laptop**, providers can't reach `localhost`. Start a tunnel (`ngrok http 4000`) and put its https address in
`PUBLIC_URL`. All channel keys and email passwords are saved **encrypted** with `SECRETS_KEY` and never sent back.
App keys (Meta app secret + verify token, Shopify, Google, Microsoft, the upload limit, the inbound email domain) can be set
in **Super Admin → Settings** instead of `.env`; those win, and are read again within 30 seconds of saving.

| Channel | One-time setup | Connect the inbox |
|---|---|---|
| **Website widget** | — | Nothing: a new web inbox gets a token. Add `<script src="PUBLIC_URL/widget.js" data-token="web_…" defer></script>` to the website. Optional `config.allowed_domains`. |
| **WhatsApp** | Meta app → WhatsApp → Webhook: URL `PUBLIC_URL/webhooks/whatsapp`, verify token = `META_VERIFY_TOKEN`; `.env` → `META_APP_SECRET` | `POST /inboxes/:id/connect` `{ "credentials": { "phone_number_id": "…", "access_token": "…" } }` |
| **Messenger** | Meta app → Messenger webhook: `PUBLIC_URL/webhooks/meta` | `{ "page_id": "…", "page_access_token": "…" }` (the page is subscribed for you) |
| **Instagram** | Meta app → Instagram webhook: `PUBLIC_URL/webhooks/meta` | `{ "instagram_account_id": "…", "page_access_token": "…" }` |
| **Telegram** | — (needs an https `PUBLIC_URL`) | `{ "bot_token": "…" }` (the webhook is registered for you) |
| **SMS (Twilio)** | Twilio → your number → "A message comes in": `PUBLIC_URL/webhooks/twilio` | `{ "account_sid": "…", "auth_token": "…", "phone_number": "+1…" }` |
| **LINE** | LINE Developers → your channel → Messaging API → Webhook URL: `PUBLIC_URL/webhooks/line` | `{ "channel_secret": "…", "channel_access_token": "…" }` |
| **API (your own app)** | — | `{ "webhook_url": "https://yourapp.com/hook" }` → you get an inbox key + an API key (shown once). Agent replies are POSTed to your webhook, signed: `x-synexadesk-signature: sha256=<HMAC of the body with the API key>` |
| **TikTok** | Super Admin → Settings → TikTok (`TIKTOK_APP_ID` + secret); in the TikTok developer portal add `PUBLIC_URL/oauth/tiktok/callback` as the redirect URI | Configuration → **Sign in with TikTok** (a TikTok business account). The webhook `PUBLIC_URL/webhooks/tiktok` is set for you. Pictures go both ways; other files go as links. |
| **Gmail / Outlook** | Super Admin → Settings → Google (`GOOGLE_OAUTH_CLIENT_ID` + secret) or Microsoft (`AZURE_APP_ID` + secret); add `PUBLIC_URL/oauth/email/callback` as a redirect URI in Google Cloud / Azure | Configuration → **Sign in with Google / Microsoft**. IMAP + SMTP are set up for you and log in with a token (no password is kept) |
| **Email** | Forward your support address to the inbox's address (`support-xxxx@EMAIL_INBOUND_DOMAIN`); your email service posts each email to `/webhooks/email` with `x-synexadesk-secret` | `PUT /inboxes/:id/email-settings` (IMAP to read a mailbox every minute, SMTP to send replies; both are tested before saving) |
| **Shopify** | Fill in `shopify-app/shopify.app.toml`, deploy with the Shopify CLI; `.env` → `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` | `POST /shopify/connect` `{ "shop": "abc.myshopify.com" }` → open `install_url`. The shop turns the chat on in Themes → App embeds. Orders are not copied: the ticket panel and the order actions ask Shopify live. |

Rules that are built in:
* WhatsApp / Instagram / Messenger only allow replies **within 24 hours** of the customer's last message → after that the reply fails with that reason.
* Statuses only move forward (`sending → sent → delivered → read`).
* A **solved** ticket reopens when the customer writes again; a **closed** one starts a new follow-up ticket.
* New tickets are auto-assigned (if on) to the online agent with the fewest open tickets.
* One provider account can be connected to only one inbox in all of OmniDesk.
* **Greeting / away message** (Settings → Inboxes): sent when a new conversation starts on WhatsApp, Instagram, Messenger,
  Telegram, SMS, email, LINE or API. Outside business hours the away message is sent instead. They don't count as the first reply (SLA).
* **Webhooks** (Settings → Integrations): each event is POSTed to the store's server with
  `x-synexadesk-event` and `x-synexadesk-signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>`. Sent in the
  background, no retries yet (that comes with the queue). Only `https://` addresses on the public internet are allowed
  (`ALLOW_PRIVATE_WEBHOOK_URLS=true` allows `http://` and local addresses while developing).
* **Dashboard apps**: the store's page opens from the ticket screen (right column → Apps) and gets
  `postMessage({ event: "appContext", data: { ticket, contact } })` (again when it sends `"omnidesk-dashboard-app:fetch-info"`).
* **Files**: agents can send a file with a reply or a note. Each channel gets it its own way (WhatsApp / Messenger / Telegram /
  LINE pictures as real media, email as an attachment, SMS as MMS, otherwise a link). Customers' files are downloaded and kept
  by OmniDesk (`UPLOAD_DIR`), because the providers' links stop working.

---

## 6. Database

* The SQL files in `database/migrations` are the **source of truth**. To change the database, add a new
  file (`004_something.sql`) and run `npm run db:migrate` — files that already ran are skipped
  (they are listed in the `schema_migrations` table).
* After a migration, run `npm run db:pull` so Prisma (`prisma/schema.prisma`) learns the new columns.
* Two connections in `.env`:
  * `DIRECT_URL` — admin, only for migrations.
  * `DATABASE_URL` — the API, as `omnidesk_app`, through the Supabase **session pooler (port 5432)**.

---

## 7. Tests

```bash
cd nest-service
npm run test:e2e
```

132 tests run against the real database: login and sessions, store isolation (one store can't read or
link another store's data), admin-only routes, settings, contacts, tickets, AI drafts, invite / reset emails,
My Inbox notifications, Profile settings and two-factor login, SLA clocks, auto-resolve, CSAT surveys,
message search, custom attributes, automations, macros, custom roles, assignment policies, audit logs, SSO settings,
WhatsApp templates, companies, segments, CSV import, merging contacts, "active now", reports, post comments, and every channel:
WhatsApp, Instagram, Messenger, Telegram, SMS, Email, LINE, the API channel, Shopify and the widget (with live Socket.io events),
greeting / away messages, files (sent, kept, signed links), Gmail / Outlook sign-in, TikTok (sign-in, signed webhooks,
pictures, read receipts, token renewal), webhooks + dashboard apps (Integrations), and Super Admin.
The providers are replaced by a pretend server (`test/fake-provider.ts`), so no real keys are needed.
Everything a test creates is named `E2E …` / `e2e-…` and is deleted at the end.

---

## 8. Captain AI Pipeline (`ai-service/` + `nest-service/`)

NestJS is the harness (`modules/captain/` + `modules/internal-ai/`); FastAPI + LangGraph (`ai-service/`) runs the reply graph and never touches Postgres or store API keys directly.

### Run the AI service
```bash
cd ai-service
cp .env.example .env         # set SERVICE_TOKEN (must match nest-service/.env) and NEST_INTERNAL_URL=http://localhost:4000
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```
### Tests, evals & live demo
```bash
cd ai-service
.venv/bin/pytest -v
.venv/bin/python -m app.evals.run
.venv/bin/python -m app.evals.run --provider groq
.venv/bin/python -m app.evals.live_demo "Where is my order?"
```

### Switch LLM provider (mock vs Groq)
- **Mock (default):** `LLM_PROVIDER=mock` in `ai-service/.env` — runs LangChain's `MockChatModel` with zero network calls.
- **Groq (real LLM):** Set `LLM_PROVIDER=groq`, `GROQ_API_KEY=<your-key>`, and optionally `GROQ_MODEL=openai/gpt-oss-120b` in `ai-service/.env` (timeout 20s, `max_retries=1`). Real `input_tokens` and `output_tokens` are returned in `ReplyResponse.usage` and logged to `captain_runs`.

### Turn Captain ON and OFF
- **OFF (default):** Leave `AI_SERVICE_URL=""` empty in `nest-service/.env`. Nothing is called, no `captain_runs` rows are written, and inbound tickets route straight to agents as before.
- **ON:** Set **both** `AI_SERVICE_URL=http://localhost:8000` and `SERVICE_TOKEN=<shared-secret>` in `nest-service/.env`, and set the matching `SERVICE_TOKEN=<shared-secret>` + `NEST_INTERNAL_URL=http://localhost:4000` in `ai-service/.env`.
- **Monthly budget:** `CAPTAIN_MONTHLY_TOKEN_BUDGET` (default `500000` tokens/store/month; `0` = unlimited), read from Super Admin → Settings (`CAPTAIN_MONTHLY_TOKEN_BUDGET`) first, then `nest-service/.env`.

### Env variables
- **NestJS (`nest-service/.env`):** `AI_SERVICE_URL` (no default; empty = OFF), `SERVICE_TOKEN`, `CAPTAIN_MONTHLY_TOKEN_BUDGET` (default `500000`).
- **AI service (`ai-service/.env`):** `ENVIRONMENT`, `PORT` (`8000`), `SERVICE_TOKEN`, `NEST_INTERNAL_URL` (`http://localhost:4000`), `NEST_TOOL_TIMEOUT_SECONDS` (`5.0`), `LLM_PROVIDER` (`mock` | `groq`), `GROQ_API_KEY`, `GROQ_MODEL` (`openai/gpt-oss-120b`), `OPENAI_API_KEY`, `GEMINI_API_KEY`, `PINECONE_API_KEY`, `PINECONE_ENVIRONMENT`, `SERVICE_API_KEY` (legacy `/suggest` endpoints).

### Tools

What each AI tool does and its limitations: see [`ai-service/app/tools/README.md`](ai-service/app/tools/README.md).

### Contracts
- **Nest → AI (`POST /v1/reply`, header `x-service-token`):** sends `run_id`, `store`, `assistant` (`instructions`, `guidelines`, `guardrails`, `scenarios`, `tools` metadata without keys/URLs, `review_on`), `ticket` (`id`, `channel`, `status`, `labels`), `contact` (`id`, `name`, `email`, `language`, `email_verified`), and masked/trimmed `history`.
- **AI → Nest (`ReplyResponse`):** returns `run_id`, `outcome` (`replied | drafted | handed_off | resolved | error`), `text`, `confidence`, `intent`, `sentiment`, `sources`, `tools_used`, `guard`, `usage`, `error`. On gate block, AI failure, or `handed_off`, Nest falls back to `pickAgent` + agent notification.
- **AI → Nest (`POST /internal/ai/*`, header `x-service-token`):** `find-order`, `contacts`, `labels`, `handoff`, and `tools/run` (checks store, ticket, inbox assistant, `require_email_verification`, `isAllowedOutgoingUrl`, decrypts secrets in Nest, truncates output).

---

## 9. What comes next

* **Queue** (BullMQ + Redis): move `OutboundService.deliver()`, webhook work and the email timer into workers.
* **Real LLM / Pinecone keys:** plug in `OPENAI_API_KEY` / `GEMINI_API_KEY` / `PINECONE_API_KEY` when moving past the local store and mock chat model.
* Channel extras still open: Messenger read receipts, typing indicators.
* Webhook retries (when the store's server is down) come with the queue.
* App integrations (Slack, Linear, Notion, Google Translate, Dialogflow, Dyte) are not built: their cards say "Coming soon".
  OpenAI comes with the AI part.
* Files are kept on the server's disk (`UPLOAD_DIR`). With several servers, move `common/file-storage.ts` to S3 / Supabase Storage (only that file changes).
* More modules: campaigns, help center.
* Custom roles: live updates (Socket.io) still go to every agent of the store; filter them per agent's ticket scope.
* Personal API tokens (`omd_usr_…`) work everywhere a login works, except Super Admin.
