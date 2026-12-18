-- =====================================================================================
--  OmniDesk — PostgreSQL database design (draft for review)
--  Target: PostgreSQL 15+   ·   Multi-tenant: shared database, every row has tenant_id
-- =====================================================================================
--
--  HOW TENANTS ARE KEPT APART
--    * A tenant = one Shopify store (ABC Fashion, Acme Retail Hub, …).
--    * Every tenant-owned table has  tenant_id uuid NOT NULL.
--    * Row Level Security (section 17) only shows rows of the current tenant. The API runs each
--      request in a transaction with:   SET LOCAL app.tenant_id = '<tenant uuid>';
--      (the Nest backend already picks the tenant per request with x-tenant-id + AsyncLocalStorage).
--    * The Super Admin console connects with a separate role that has BYPASSRLS.
--
--  CONVENTIONS
--    * ids: uuid (gen_random_uuid()), except audit_logs (bigint, high volume).
--    * times: timestamptz.  created_at / updated_at on most tables (updated_at kept by a trigger).
--    * "enum" columns are text + CHECK, so new values are a one-line change.
--    * Secrets (API keys, passwords, OAuth tokens) are stored ENCRYPTED BY THE APP in *_encrypted bytea.
--      Login tokens are stored only as a hash (*_hash).
--    * Flexible settings that the UI edits as one block (widget look, automation conditions…) use jsonb.
--
--  NOT IN THE DATABASE (on purpose)
--    * "Online now / current page" of shoppers (Contacts → Active) and agent typing/presence: Redis.
--    * Uploaded files (attachments, PDFs, recordings): object storage (S3); only the storage key is here.
--
--  SECTIONS
--     0  Extensions & helpers           10  Captain (AI assistant)
--     1  Platform: tenants & users      11  Comments (Facebook / Instagram / TikTok)
--     2  Agents, roles, teams           12  My Inbox notifications
--     3  Inboxes (channels)             13  Calls
--     4  Labels & custom attributes     14  Campaigns
--     5  Contacts & companies           15  Help Center
--     6  SLA policies                   16  Shopify orders (cache) & audit log
--     7  Tickets & messages             17  Row Level Security + triggers
--     8  Account settings pages         18  (end) notes for later
--     9  Integrations, webhooks, templates
-- =====================================================================================


-- =====================================================================================
-- 0. EXTENSIONS & HELPERS
-- =====================================================================================
CREATE EXTENSION IF NOT EXISTS citext;    -- case-insensitive emails / domains
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- fast "contains" search on names and emails
CREATE EXTENSION IF NOT EXISTS vector;    -- pgvector: Captain FAQ search by meaning

-- Tenant of the current request (NULL when not set)
CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Keeps updated_at fresh on every UPDATE (attached to tables in section 17)
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;


-- =====================================================================================
-- 1. PLATFORM: TENANTS & USERS
-- =====================================================================================

-- One Shopify store / account. Settings → Account settings edits most of these columns.
CREATE TABLE tenants (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,  -- "Account ID" shown to support
  name                     text NOT NULL,
  slug                     text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  status                   text NOT NULL DEFAULT 'active'
                             CHECK (status IN ('active', 'suspended', 'deletion_requested')),
  plan                     text NOT NULL DEFAULT 'shopify' CHECK (plan IN ('shopify', 'shopify_plus')),
  features                 text[] NOT NULL DEFAULT '{captain}',          -- Super Admin → Accounts
  -- Shopify connection
  shopify_domain           citext UNIQUE,                                -- abcfashion.myshopify.com
  shopify_token_encrypted  bytea,
  shopify_installed_at     timestamptz,
  -- Account settings
  support_email            citext,
  language                 text NOT NULL DEFAULT 'en',
  currency                 char(3) NOT NULL DEFAULT 'PKR',
  timezone                 text NOT NULL DEFAULT 'Asia/Karachi',
  auto_resolve_days        smallint NOT NULL DEFAULT 0 CHECK (auto_resolve_days BETWEEN 0 AND 90),  -- 0 = off
  auto_resolve_message     text,
  continuity_via_email     boolean NOT NULL DEFAULT true,
  audio_transcription      boolean NOT NULL DEFAULT false,
  urgent_audio_alert       boolean NOT NULL DEFAULT true,
  -- Ticket numbers (#1042) are per tenant; see trigger assign_ticket_number()
  last_ticket_number       integer NOT NULL DEFAULT 1000,
  deletion_requested_at    timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- A person who can log in. One user can work in several tenants (see tenant_members).
CREATE TABLE users (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                    citext NOT NULL UNIQUE,
  name                     text NOT NULL,
  display_name             text,                       -- shown to customers on replies
  avatar_url               text,
  password_hash            text,                       -- NULL when the user only signs in with SSO
  is_super_admin           boolean NOT NULL DEFAULT false,
  mfa_enabled              boolean NOT NULL DEFAULT false,
  mfa_secret_encrypted     bytea,
  -- Profile settings → Preferences
  ui_language              text NOT NULL DEFAULT 'en',
  font_size                text NOT NULL DEFAULT 'default' CHECK (font_size IN ('small', 'default', 'large')),
  send_hotkey              text NOT NULL DEFAULT 'cmd_enter' CHECK (send_hotkey IN ('enter', 'cmd_enter')),
  signature                text,
  signature_enabled        boolean NOT NULL DEFAULT false,
  -- Profile settings → Notifications → Audio alerts
  audio_tone               text NOT NULL DEFAULT 'ding' CHECK (audio_tone IN ('ding', 'bell', 'none')),
  audio_events             text NOT NULL DEFAULT 'assigned' CHECK (audio_events IN ('all', 'assigned')),
  audio_only_when_hidden   boolean NOT NULL DEFAULT true,
  last_sign_in_at          timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- Profile settings → Password & security → Active sessions
CREATE TABLE user_sessions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_token_hash        text NOT NULL UNIQUE,       -- hash of the latest access token
  refresh_token_hash       text NOT NULL UNIQUE,       -- hash of the refresh token (changes on every refresh)
  device                   text,                       -- "Chrome on macOS"
  ip_address               inet,
  location                 text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  last_active_at           timestamptz NOT NULL DEFAULT now(),
  expires_at               timestamptz NOT NULL,       -- the session (refresh token) ends here
  revoked_at               timestamptz                 -- set on logout
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- Super Admin → Platform apps (API apps for the whole installation)
CREATE TABLE platform_apps (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                     text NOT NULL,
  webhook_url              text NOT NULL CHECK (webhook_url ~ '^https://'),
  created_at               timestamptz NOT NULL DEFAULT now()
);

-- Personal API keys (Profile → Access token) and platform-app tokens. Only the hash is stored.
CREATE TABLE access_tokens (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  uuid REFERENCES users(id) ON DELETE CASCADE,
  platform_app_id          uuid REFERENCES platform_apps(id) ON DELETE CASCADE,
  token_hash               text NOT NULL UNIQUE,
  token_prefix             text NOT NULL,              -- first characters, to show "omd_7f3k••••"
  last_used_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  revoked_at               timestamptz,
  CHECK (num_nonnulls(user_id, platform_app_id) = 1)  -- belongs to exactly one owner
);

-- Super Admin → Settings: AI keys & models, branding (key/value)
CREATE TABLE platform_settings (
  key                      text PRIMARY KEY,           -- 'captain.reply_model', 'branding.name', …
  value                    jsonb,
  secret_encrypted         bytea,                      -- for API keys
  updated_by               uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at               timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================================
-- 2. AGENTS, ROLES, TEAMS, ASSIGNMENT
-- =====================================================================================

-- Settings → Custom roles
CREATE TABLE custom_roles (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  description              text,
  permissions              text[] NOT NULL CHECK (cardinality(permissions) > 0
                             AND permissions <@ ARRAY['conversation_manage', 'conversation_unassigned_manage',
                               'conversation_participating_manage', 'contact_manage', 'report_manage',
                               'knowledge_base_manage']),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX custom_roles_name_uq ON custom_roles (tenant_id, lower(name));

-- Settings → Agents: a user working in a tenant
CREATE TABLE tenant_members (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id                  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                     text NOT NULL DEFAULT 'agent' CHECK (role IN ('administrator', 'agent')),
  custom_role_id           uuid REFERENCES custom_roles(id) ON DELETE SET NULL,
  availability             text NOT NULL DEFAULT 'offline' CHECK (availability IN ('online', 'busy', 'offline')),
  accepts_new_tickets      boolean NOT NULL DEFAULT true,     -- off = "Work paused", auto-assign skips them
  invited_by               uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  invitation_accepted_at   timestamptz,                       -- NULL = "Invite pending"
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

-- Profile settings → Notifications: email / push per event
CREATE TABLE member_notification_settings (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  member_id                uuid NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
  event                    text NOT NULL CHECK (event IN ('ticket_created', 'ticket_assigned', 'mentioned',
                             'new_message', 'sla_breach')),
  email                    boolean NOT NULL DEFAULT false,
  push                     boolean NOT NULL DEFAULT true,
  PRIMARY KEY (member_id, event)
);

-- Settings → Teams
CREATE TABLE teams (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  description              text,
  allow_auto_assign        boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX teams_name_uq ON teams (tenant_id, lower(name));

CREATE TABLE team_members (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  team_id                  uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  member_id                uuid NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, member_id)
);
CREATE INDEX team_members_member_idx ON team_members (member_id);


-- =====================================================================================
-- 3. INBOXES (CHANNELS)  — Settings → Inboxes
-- =====================================================================================

-- Captain assistant comes first because an inbox points to the one assistant that answers it.
-- (The rest of Captain is in section 10.)
CREATE TABLE captain_assistants (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                       text NOT NULL,                  -- e.g. "Emily", "ABC Fashion Helper"
  description                text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  product_name               text NOT NULL DEFAULT '',
  avatar_url                 text,
  instructions               text NOT NULL DEFAULT '',
  -- Settings → Basic → Features
  feature_conversation_faqs  boolean NOT NULL DEFAULT true,  -- suggest FAQs from solved tickets
  feature_memories           boolean NOT NULL DEFAULT false,
  feature_citations          boolean NOT NULL DEFAULT true,
  feature_contact_attributes boolean NOT NULL DEFAULT true,
  -- Settings → System
  review_enabled             boolean NOT NULL DEFAULT false, -- "Review replies before sending"
  reviewer_member_id         uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  review_by_anyone           boolean NOT NULL DEFAULT false, -- reviewer = "Anyone on the team"
  inactivity_mode            text NOT NULL DEFAULT 'review' CHECK (inactivity_mode IN ('disabled', 'always', 'review')),
  inactivity_minutes         integer NOT NULL DEFAULT 60 CHECK (inactivity_minutes > 0),
  send_resolution_message    boolean NOT NULL DEFAULT true,
  resolution_message         text NOT NULL DEFAULT '',
  handoff_message            text NOT NULL DEFAULT '',
  email_signature_html       text NOT NULL DEFAULT '',
  -- Settings → Audience / Schedule
  audience_mode              text NOT NULL DEFAULT 'everyone' CHECK (audience_mode IN ('everyone', 'specific')),
  audience_match             text NOT NULL DEFAULT 'all' CHECK (audience_match IN ('all', 'any')),
  audience_conditions        jsonb NOT NULL DEFAULT '[]',   -- [{attribute, operator, value}]
  schedule                   text NOT NULL DEFAULT 'always'
                               CHECK (schedule IN ('always', 'business_hours', 'outside_business_hours')),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inboxes (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  channel_type             text NOT NULL CHECK (channel_type IN ('web', 'whatsapp', 'instagram', 'messenger',
                             'facebook', 'tiktok', 'email', 'shopify', 'sms', 'telegram', 'line', 'api')),
  assistant_id             uuid REFERENCES captain_assistants(id) ON DELETE SET NULL, -- one assistant per inbox
  -- Settings tab
  greeting_enabled         boolean NOT NULL DEFAULT false,
  greeting_message         text,
  auto_assign              boolean NOT NULL DEFAULT true,
  -- CSAT tab
  csat_enabled             boolean NOT NULL DEFAULT false,
  csat_display_type        text NOT NULL DEFAULT 'emoji' CHECK (csat_display_type IN ('emoji', 'star')),
  csat_message             text,
  -- Business hours tab (the days are in inbox_business_hours)
  business_hours_enabled   boolean NOT NULL DEFAULT false,
  timezone                 text NOT NULL DEFAULT 'Asia/Karachi',
  out_of_office_message    text,
  -- Configuration tab
  config                   jsonb NOT NULL DEFAULT '{}',     -- non-secret details: phone number, page, domain, store URL
  secrets_encrypted        bytea,                           -- API keys, bot tokens
  -- Website only: Pre-chat form + Widget builder
  prechat_enabled          boolean NOT NULL DEFAULT false,
  prechat_message          text,
  prechat_fields           jsonb NOT NULL DEFAULT '[]',     -- [{key, label, enabled, required}]
  widget_settings          jsonb NOT NULL DEFAULT '{}',     -- {color, position, title, tagline, replyTime}
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inboxes_tenant_idx ON inboxes (tenant_id, channel_type);
CREATE INDEX inboxes_assistant_idx ON inboxes (assistant_id) WHERE assistant_id IS NOT NULL;

-- Email inboxes: provider sign-in, or IMAP (read) + SMTP (send). Passwords/tokens encrypted.
CREATE TABLE inbox_email_settings (
  inbox_id                 uuid PRIMARY KEY REFERENCES inboxes(id) ON DELETE CASCADE,
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email_address            citext NOT NULL,
  provider                 text NOT NULL DEFAULT 'other' CHECK (provider IN ('google', 'microsoft', 'other')),
  oauth_token_encrypted    bytea,                           -- google / microsoft
  forward_to_address       citext UNIQUE,                   -- "Forward to email" address
  imap_enabled             boolean NOT NULL DEFAULT false,
  imap_address             text,
  imap_port                integer CHECK (imap_port BETWEEN 1 AND 65535),
  imap_login               text,
  imap_password_encrypted  bytea,
  imap_ssl                 boolean NOT NULL DEFAULT true,
  imap_auth                text NOT NULL DEFAULT 'plain' CHECK (imap_auth IN ('plain', 'login', 'cram-md5')),
  smtp_enabled             boolean NOT NULL DEFAULT false,
  smtp_address             text,
  smtp_port                integer CHECK (smtp_port BETWEEN 1 AND 65535),
  smtp_login               text,
  smtp_password_encrypted  bytea,
  smtp_domain              text,
  smtp_encryption          text NOT NULL DEFAULT 'starttls' CHECK (smtp_encryption IN ('ssl', 'starttls')),
  smtp_verify_mode         text NOT NULL DEFAULT 'none'
                             CHECK (smtp_verify_mode IN ('none', 'peer', 'client_once', 'fail_if_no_peer_cert')),
  smtp_auth                text NOT NULL DEFAULT 'login'
                             CHECK (smtp_auth IN ('plain', 'login', 'cram-md5', 'xoauth', 'xoauth2', 'ntlm', 'gssapi')),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT imap_enabled OR (imap_address IS NOT NULL AND imap_port IS NOT NULL AND imap_login IS NOT NULL)),
  CHECK (NOT smtp_enabled OR (smtp_address IS NOT NULL AND smtp_port IS NOT NULL AND smtp_login IS NOT NULL))
);

-- Collaborators tab: agents who work in this inbox
CREATE TABLE inbox_members (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  member_id                uuid NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
  PRIMARY KEY (inbox_id, member_id)
);
CREATE INDEX inbox_members_member_idx ON inbox_members (member_id);

-- Business hours tab: one row per weekday (0 = Monday … 6 = Sunday)
CREATE TABLE inbox_business_hours (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  day_of_week              smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  is_open                  boolean NOT NULL DEFAULT true,
  opens_at                 time NOT NULL DEFAULT '09:00',
  closes_at                time NOT NULL DEFAULT '18:00',
  PRIMARY KEY (inbox_id, day_of_week),
  CHECK (NOT is_open OR closes_at > opens_at)
);

-- Settings → Agent assignment
CREATE TABLE assignment_policies (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  method                   text NOT NULL CHECK (method IN ('round_robin', 'balanced')),
  agent_capacity           integer NOT NULL DEFAULT 10 CHECK (agent_capacity BETWEEN 1 AND 100),
  enabled                  boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE assignment_policy_inboxes (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  policy_id                uuid NOT NULL REFERENCES assignment_policies(id) ON DELETE CASCADE,
  inbox_id                 uuid NOT NULL UNIQUE REFERENCES inboxes(id) ON DELETE CASCADE, -- one policy per inbox
  PRIMARY KEY (policy_id, inbox_id)
);


-- =====================================================================================
-- 4. LABELS & CUSTOM ATTRIBUTES
-- =====================================================================================

-- Settings → Labels (also used as ticket tags, contact labels, campaign audiences)
CREATE TABLE labels (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title                    text NOT NULL CHECK (title ~ '^[a-z0-9_-]+$'),   -- lowercase, no spaces
  description              text,
  color                    char(7) NOT NULL DEFAULT '#2a78d6' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  show_in_sidebar          boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, title)
);

-- Settings → Custom attributes (+ Conversation workflow: required_before_solve)
CREATE TABLE custom_attribute_definitions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  applies_to               text NOT NULL CHECK (applies_to IN ('contact', 'ticket')),
  display_name             text NOT NULL,
  key                      text NOT NULL CHECK (key ~ '^[a-z0-9_]+$'),
  value_type               text NOT NULL CHECK (value_type IN ('text', 'number', 'link', 'date', 'list', 'checkbox')),
  list_values              text[] NOT NULL DEFAULT '{}',
  description              text,
  required_before_solve    boolean NOT NULL DEFAULT false,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, applies_to, key),
  CHECK (value_type <> 'list' OR cardinality(list_values) >= 2),
  CHECK (NOT required_before_solve OR applies_to = 'ticket')
);


-- =====================================================================================
-- 5. CONTACTS & COMPANIES
-- =====================================================================================

CREATE TABLE companies (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  domain                   citext,                                      -- noorboutique.pk
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX companies_domain_uq ON companies (tenant_id, domain) WHERE domain IS NOT NULL;

-- Contacts → All contacts. Also the "customer" shown in a ticket.
CREATE TABLE contacts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  company_id               uuid REFERENCES companies(id) ON DELETE SET NULL,
  name                     text NOT NULL,
  email                    citext,
  phone                    text,
  city                     text,
  country                  text,
  custom_attributes        jsonb NOT NULL DEFAULT '{}',    -- {customer_tier: "Gold", birthday: "1995-04-02"}
  blocked                  boolean NOT NULL DEFAULT false,
  -- Shopify
  shopify_customer_id      bigint,
  total_spent              numeric(12, 2) NOT NULL DEFAULT 0,
  last_activity_at         timestamptz NOT NULL DEFAULT now(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
CREATE UNIQUE INDEX contacts_email_uq ON contacts (tenant_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX contacts_shopify_uq ON contacts (tenant_id, shopify_customer_id) WHERE shopify_customer_id IS NOT NULL;
CREATE INDEX contacts_phone_idx ON contacts (tenant_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX contacts_activity_idx ON contacts (tenant_id, last_activity_at DESC);
CREATE INDEX contacts_company_idx ON contacts (company_id) WHERE company_id IS NOT NULL;
CREATE INDEX contacts_name_trgm ON contacts USING gin (name gin_trgm_ops);         -- search box
CREATE INDEX contacts_email_trgm ON contacts USING gin ((email::text) gin_trgm_ops);

-- How one contact is reached on each channel (WhatsApp number, Instagram id, widget visitor…)
CREATE TABLE contact_identities (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id               uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  source_id                text NOT NULL,                      -- id of the person inside that channel
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbox_id, source_id)
);
CREATE INDEX contact_identities_contact_idx ON contact_identities (contact_id);

CREATE TABLE contact_labels (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id               uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  label_id                 uuid NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (contact_id, label_id)
);
CREATE INDEX contact_labels_label_idx ON contact_labels (label_id);   -- Contacts → Tagged with

CREATE TABLE contact_notes (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id               uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  author_member_id         uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  body                     text NOT NULL CHECK (length(trim(body)) > 0),
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_notes_contact_idx ON contact_notes (contact_id, created_at DESC);

-- Contacts → Segments (saved filters)
CREATE TABLE segments (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  filter                   jsonb NOT NULL,                     -- {label, city, company}
  created_by               uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now()
);

-- Settings → Data (CSV imports and their progress)
CREATE TABLE data_imports (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind                     text NOT NULL DEFAULT 'contacts' CHECK (kind IN ('contacts')),
  file_name                text NOT NULL,
  storage_key              text,
  status                   text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'failed')),
  total_rows               integer NOT NULL DEFAULT 0,
  imported_rows            integer NOT NULL DEFAULT 0,
  skipped_rows             integer NOT NULL DEFAULT 0,          -- already existed
  invalid_rows             integer NOT NULL DEFAULT 0,
  error_message            text,
  created_by               uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  finished_at              timestamptz
);


-- =====================================================================================
-- 6. SLA POLICIES — Settings → SLA
-- =====================================================================================
CREATE TABLE sla_policies (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  description              text,
  first_response_minutes   integer NOT NULL CHECK (first_response_minutes > 0),
  next_response_minutes    integer CHECK (next_response_minutes > 0),
  resolution_minutes       integer NOT NULL CHECK (resolution_minutes > 0),
  business_hours_only      boolean NOT NULL DEFAULT false,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (resolution_minutes >= first_response_minutes)
);


-- =====================================================================================
-- 7. TICKETS & MESSAGES  (the backend's "conversations" module works on these tables)
-- =====================================================================================

CREATE TABLE tickets (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number                   integer NOT NULL,                  -- #1042, per tenant (set by trigger)
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE RESTRICT,
  contact_id               uuid REFERENCES contacts(id) ON DELETE SET NULL,  -- tickets stay if a contact is deleted
  subject                  text NOT NULL DEFAULT '',
  status                   text NOT NULL DEFAULT 'new'
                             CHECK (status IN ('new', 'open', 'pending', 'on_hold', 'solved', 'closed')),
  priority                 text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  type                     text NOT NULL DEFAULT 'question' CHECK (type IN ('question', 'problem', 'incident', 'task')),
  assignee_member_id       uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  assigned_to_ai           boolean NOT NULL DEFAULT false,    -- "AI Agent" in the assignee list
  team_id                  uuid REFERENCES teams(id) ON DELETE SET NULL,
  sla_policy_id            uuid REFERENCES sla_policies(id) ON DELETE SET NULL,
  first_response_due_at    timestamptz,
  next_response_due_at     timestamptz,
  resolution_due_at        timestamptz,
  first_replied_at         timestamptz,
  waiting_since            timestamptz,                       -- customer wrote last, nobody answered (Unattended)
  snoozed_until            timestamptz,
  solved_at                timestamptz,
  closed_at                timestamptz,
  order_number             text,                              -- linked Shopify order, e.g. "#4821"
  custom_attributes        jsonb NOT NULL DEFAULT '{}',
  external_id              text,                              -- chat id in the channel (e.g. web widget conversation)
  follow_up_of_id          uuid REFERENCES tickets(id) ON DELETE SET NULL,  -- customer wrote again after Closed
  last_activity_at         timestamptz NOT NULL DEFAULT now(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  CHECK (NOT (assigned_to_ai AND assignee_member_id IS NOT NULL))
);
-- The ticket list views: My open, Unassigned, Pending, On-hold, Solved, All; channel filter
CREATE INDEX tickets_list_idx       ON tickets (tenant_id, status, last_activity_at DESC);
CREATE INDEX tickets_assignee_idx   ON tickets (tenant_id, assignee_member_id, status) WHERE assignee_member_id IS NOT NULL;
CREATE INDEX tickets_unassigned_idx ON tickets (tenant_id, last_activity_at DESC)
                                      WHERE assignee_member_id IS NULL AND NOT assigned_to_ai AND status IN ('new', 'open');
CREATE INDEX tickets_inbox_idx      ON tickets (inbox_id, status);
CREATE INDEX tickets_team_idx       ON tickets (team_id) WHERE team_id IS NOT NULL;
CREATE INDEX tickets_contact_idx    ON tickets (contact_id, created_at DESC);
CREATE INDEX tickets_unattended_idx ON tickets (tenant_id, waiting_since) WHERE waiting_since IS NOT NULL;
CREATE INDEX tickets_sla_due_idx    ON tickets (tenant_id, first_response_due_at)
                                      WHERE first_replied_at IS NULL AND status IN ('new', 'open');
CREATE UNIQUE INDEX tickets_external_uq ON tickets (inbox_id, external_id) WHERE external_id IS NOT NULL;

-- Ticket tags (= labels)
CREATE TABLE ticket_labels (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id                uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  label_id                 uuid NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, label_id)
);
CREATE INDEX ticket_labels_label_idx ON ticket_labels (label_id);

-- Agents who replied in / were added to a ticket ("Participating")
CREATE TABLE ticket_participants (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id                uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  member_id                uuid NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, member_id)
);
CREATE INDEX ticket_participants_member_idx ON ticket_participants (member_id);

-- Everything in the ticket thread.
--   kind:  incoming      = customer message              (UI kind "customer")
--          outgoing      = public reply by agent/Captain (UI kind "agent")
--          note          = internal note                 (UI kind "note")
--          ai_suggestion = Copilot suggested reply       (UI kind "ai")
--          ai_draft      = Captain reply waiting review  (UI kind "draft", details in ai_drafts)
--          activity      = "Status changed to Pending"   (UI kind "event")
CREATE TABLE messages (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id                uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind                     text NOT NULL CHECK (kind IN ('incoming', 'outgoing', 'note', 'ai_suggestion', 'ai_draft', 'activity')),
  sender_type              text NOT NULL CHECK (sender_type IN ('contact', 'member', 'assistant', 'system')),
  sender_contact_id        uuid REFERENCES contacts(id) ON DELETE SET NULL,
  sender_member_id         uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  sender_assistant_id      uuid REFERENCES captain_assistants(id) ON DELETE SET NULL,
  sender_name              text NOT NULL,                     -- name at the time (kept if the person is deleted)
  content                  text NOT NULL DEFAULT '',
  content_attributes       jsonb NOT NULL DEFAULT '{}',       -- email subject / cc / bcc, template, reply-to id …
  external_id              text,                              -- message id in WhatsApp, Instagram, email …
  delivery_status          text CHECK (delivery_status IN ('sending', 'sent', 'delivered', 'read', 'failed')),
  created_at               timestamptz NOT NULL DEFAULT now(),
  search                   tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
);
CREATE INDEX messages_ticket_idx ON messages (ticket_id, created_at);
CREATE INDEX messages_search_idx ON messages USING gin (search);
CREATE UNIQUE INDEX messages_external_uq ON messages (ticket_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE message_attachments (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  message_id               uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  file_name                text NOT NULL,
  content_type             text NOT NULL,
  size_bytes               bigint NOT NULL CHECK (size_bytes >= 0),
  storage_key              text NOT NULL,                     -- path in S3 / object storage
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX message_attachments_message_idx ON message_attachments (message_id);

-- @mentions in internal notes (→ My Inbox "Mentioned you")
CREATE TABLE message_mentions (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  message_id               uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  member_id                uuid NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, member_id)
);

-- Captain "Review replies before sending": one row per draft message
CREATE TABLE ai_drafts (
  message_id               uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id                uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  assistant_id             uuid REFERENCES captain_assistants(id) ON DELETE SET NULL,
  status                   text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'discarded', 'replaced')),
  reviewer_member_id       uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  review_by_anyone         boolean NOT NULL DEFAULT false,
  decided_by_member_id     uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  decided_at               timestamptz,
  sent_message_id          uuid REFERENCES messages(id) ON DELETE SET NULL,  -- the reply that went out (maybe edited)
  created_at               timestamptz NOT NULL DEFAULT now()
);
-- Only one waiting draft per ticket (an older one becomes "replaced")
CREATE UNIQUE INDEX ai_drafts_one_waiting_uq ON ai_drafts (ticket_id) WHERE status = 'waiting';
CREATE INDEX ai_drafts_reviewer_idx ON ai_drafts (reviewer_member_id) WHERE status = 'waiting';

-- Reports → CSAT
CREATE TABLE csat_responses (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id                uuid NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
  contact_id               uuid REFERENCES contacts(id) ON DELETE SET NULL,
  member_id                uuid REFERENCES tenant_members(id) ON DELETE SET NULL,  -- agent at the time
  rating                   smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment                  text,
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX csat_responses_report_idx ON csat_responses (tenant_id, created_at DESC);

-- Reports → SLA: each target of each ticket, met or missed
CREATE TABLE sla_events (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id                uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  sla_policy_id            uuid REFERENCES sla_policies(id) ON DELETE SET NULL,
  target                   text NOT NULL CHECK (target IN ('first_response', 'next_response', 'resolution')),
  due_at                   timestamptz NOT NULL,
  met_at                   timestamptz,
  missed_at                timestamptz,
  CHECK (met_at IS NULL OR missed_at IS NULL)
);
CREATE INDEX sla_events_ticket_idx ON sla_events (ticket_id);
CREATE INDEX sla_events_missed_idx ON sla_events (tenant_id, missed_at) WHERE missed_at IS NOT NULL;


-- =====================================================================================
-- 8. ACCOUNT SETTINGS PAGES
-- =====================================================================================

-- Settings → Canned responses (type /code in the reply box)
CREATE TABLE canned_responses (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  short_code               text NOT NULL CHECK (short_code ~ '^[a-z0-9_-]+$'),
  content                  text NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, short_code)
);

-- Settings → Automation: when <event> → if <conditions> → then <actions>
CREATE TABLE automation_rules (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  description              text,
  event_name               text NOT NULL CHECK (event_name IN ('ticket_created', 'ticket_updated', 'message_created', 'ticket_opened')),
  match                    text NOT NULL DEFAULT 'all' CHECK (match IN ('all', 'any')),
  conditions               jsonb NOT NULL DEFAULT '[]',       -- [{attribute, operator, value}]
  actions                  jsonb NOT NULL CHECK (jsonb_array_length(actions) > 0), -- [{type, value}]
  enabled                  boolean NOT NULL DEFAULT true,
  position                 integer NOT NULL DEFAULT 0,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_rules_event_idx ON automation_rules (tenant_id, event_name) WHERE enabled;

-- Settings → Macros
CREATE TABLE macros (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  visibility               text NOT NULL DEFAULT 'personal' CHECK (visibility IN ('personal', 'public')),
  owner_member_id          uuid REFERENCES tenant_members(id) ON DELETE CASCADE,
  actions                  jsonb NOT NULL CHECK (jsonb_array_length(actions) > 0),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (visibility = 'public' OR owner_member_id IS NOT NULL)
);

-- Settings → Security: SAML single sign-on
CREATE TABLE tenant_sso_settings (
  tenant_id                uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  enabled                  boolean NOT NULL DEFAULT false,
  idp_sso_url              text CHECK (idp_sso_url ~ '^https://'),
  idp_certificate          text,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (idp_sso_url IS NOT NULL AND idp_certificate LIKE '%BEGIN CERTIFICATE%'))
);


-- =====================================================================================
-- 9. INTEGRATIONS, WEBHOOKS, DASHBOARD APPS, WHATSAPP TEMPLATES
-- =====================================================================================

-- Settings → Integrations (connected apps)
CREATE TABLE integrations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id                   text NOT NULL CHECK (app_id IN ('shopify', 'slack', 'google_translate', 'linear',
                             'openai', 'notion', 'dialogflow', 'dyte')),
  settings                 jsonb NOT NULL DEFAULT '{}',
  credentials_encrypted    bytea,
  connected_by             uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  connected_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, app_id)
);

CREATE TABLE webhooks (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  url                      text NOT NULL CHECK (url ~ '^https://'),
  events                   text[] NOT NULL CHECK (cardinality(events) > 0),
  signing_secret_encrypted bytea,
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dashboard_apps (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  url                      text NOT NULL CHECK (url ~ '^https://'),
  created_at               timestamptz NOT NULL DEFAULT now()
);

-- Settings → Templates (WhatsApp, approved by Meta)
CREATE TABLE message_templates (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,  -- WhatsApp inbox
  name                     text NOT NULL CHECK (name ~ '^[a-z0-9_]+$'),
  category                 text NOT NULL CHECK (category IN ('marketing', 'utility', 'authentication')),
  language                 text NOT NULL DEFAULT 'en',
  body                     text NOT NULL,                     -- "Hi {{1}}, your order {{2}} has shipped"
  status                   text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason         text,
  meta_template_id         text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbox_id, name, language)
);


-- =====================================================================================
-- 10. CAPTAIN (AI ASSISTANT)   (captain_assistants is in section 3)
-- =====================================================================================

-- Settings → Guardrails and Response guidelines
CREATE TABLE captain_rules (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id             uuid NOT NULL REFERENCES captain_assistants(id) ON DELETE CASCADE,
  kind                     text NOT NULL CHECK (kind IN ('guardrail', 'guideline')),
  content                  text NOT NULL,
  position                 integer NOT NULL DEFAULT 0
);
CREATE INDEX captain_rules_assistant_idx ON captain_rules (assistant_id, kind, position);

-- Captain → Documents (web page, PDF, or text)
CREATE TABLE captain_documents (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id             uuid NOT NULL REFERENCES captain_assistants(id) ON DELETE CASCADE,
  name                     text NOT NULL DEFAULT '',
  source_type              text NOT NULL CHECK (source_type IN ('url', 'pdf', 'text')),
  url                      text,                              -- web page address
  storage_key              text,                              -- PDF file
  file_size_bytes          bigint,
  sync_status              text CHECK (sync_status IN ('updated', 'needs_update', 'updating', 'failed')), -- NULL for PDFs
  fail_reason              text,
  content                  text NOT NULL DEFAULT '',          -- crawled / extracted text
  used_in_tickets          integer NOT NULL DEFAULT 0,
  last_synced_at           timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (source_type <> 'url' OR url IS NOT NULL),
  CHECK (source_type <> 'pdf' OR storage_key IS NOT NULL)
);
CREATE INDEX captain_documents_assistant_idx ON captain_documents (assistant_id);

-- Captain → FAQs. status 'pending' = an FAQ suggestion waiting for review.
CREATE TABLE captain_faqs (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id             uuid NOT NULL REFERENCES captain_assistants(id) ON DELETE CASCADE,
  question                 text NOT NULL,
  answer                   text NOT NULL,
  status                   text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'pending')),
  source_type              text NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'document', 'conversation')),
  document_id              uuid REFERENCES captain_documents(id) ON DELETE CASCADE,
  created_by_member_id     uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  source_ticket_ids        uuid[] NOT NULL DEFAULT '{}',      -- suggestions: the tickets the question came from
  language                 text NOT NULL DEFAULT 'en',
  embedding                vector(1536),                      -- text-embedding-3-small
  used_in_tickets          integer NOT NULL DEFAULT 0,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (source_type <> 'document' OR document_id IS NOT NULL)
);
CREATE INDEX captain_faqs_assistant_idx ON captain_faqs (assistant_id, status);
CREATE INDEX captain_faqs_embedding_idx ON captain_faqs USING hnsw (embedding vector_cosine_ops);

-- Captain → Scenarios
CREATE TABLE captain_scenarios (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id             uuid NOT NULL REFERENCES captain_assistants(id) ON DELETE CASCADE,
  title                    text NOT NULL,
  description              text NOT NULL,                     -- when it applies
  instruction              text NOT NULL,                     -- may contain [Tool](tool://id) links
  enabled                  boolean NOT NULL DEFAULT true,
  position                 integer NOT NULL DEFAULT 0,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX captain_scenarios_assistant_idx ON captain_scenarios (assistant_id, position);

-- Captain → Tools (custom HTTP tools)
CREATE TABLE captain_tools (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id               uuid NOT NULL REFERENCES captain_assistants(id) ON DELETE CASCADE,
  name                       text NOT NULL,
  description                text NOT NULL,                   -- when Captain should use it
  method                     text NOT NULL CHECK (method IN ('GET', 'POST')),
  endpoint_url               text NOT NULL CHECK (endpoint_url ~ '^https://'),
  auth_type                  text NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer', 'basic', 'api_key')),
  auth_config_encrypted      bytea,
  headers                    jsonb NOT NULL DEFAULT '[]',     -- [{name, value}]
  parameters                 jsonb NOT NULL DEFAULT '[]',     -- [{name, type, description, required}]
  request_template           text,
  response_template          text,
  require_email_verification boolean NOT NULL DEFAULT false,
  enabled                    boolean NOT NULL DEFAULT true,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX captain_tools_name_uq ON captain_tools (assistant_id, lower(name));

-- One Captain run (a reply, a draft, a hand-over …) — Captain → Overview, Reports → Bot, Playground run details
CREATE TABLE captain_runs (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id             uuid REFERENCES captain_assistants(id) ON DELETE SET NULL,
  source                   text NOT NULL DEFAULT 'ticket' CHECK (source IN ('ticket', 'playground')),
  ticket_id                uuid REFERENCES tickets(id) ON DELETE SET NULL,
  message_id               uuid REFERENCES messages(id) ON DELETE SET NULL,
  scenario_id              uuid REFERENCES captain_scenarios(id) ON DELETE SET NULL,
  outcome                  text NOT NULL CHECK (outcome IN ('replied', 'drafted', 'handed_off', 'resolved', 'error')),
  tools_used               jsonb NOT NULL DEFAULT '[]',       -- [{tool, input, output, ms}]
  faq_ids_used             uuid[] NOT NULL DEFAULT '{}',      -- citations
  model                    text,
  input_tokens             integer NOT NULL DEFAULT 0,
  output_tokens            integer NOT NULL DEFAULT 0,
  latency_ms               integer,
  error                    text,
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX captain_runs_report_idx ON captain_runs (tenant_id, assistant_id, created_at DESC);
CREATE INDEX captain_runs_ticket_idx ON captain_runs (ticket_id) WHERE ticket_id IS NOT NULL;


-- =====================================================================================
-- 11. COMMENTS (FACEBOOK / INSTAGRAM / TIKTOK MODERATION)
-- =====================================================================================

CREATE TABLE social_posts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_id                 uuid REFERENCES inboxes(id) ON DELETE SET NULL,      -- the connected page/account
  platform                 text NOT NULL CHECK (platform IN ('instagram', 'facebook', 'tiktok')),
  external_id              text NOT NULL,
  caption                  text,
  thumbnail_url            text,
  permalink                text,
  campaign                 text,                              -- post-campaign filter
  published_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, platform, external_id)
);

-- Comments → Rules → Routing rules (what the AI does per intent)
CREATE TABLE comment_rules (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intent                   text NOT NULL CHECK (intent IN ('positive', 'price', 'question', 'order_issue',
                             'complaint', 'scam', 'vulgar', 'unclear')),
  platform                 text NOT NULL DEFAULT 'all' CHECK (platform IN ('all', 'instagram', 'facebook', 'tiktok')),
  action                   text NOT NULL CHECK (action IN ('public_reply', 'escalate', 'escalate_moderate', 'needs_review')),
  confidence_threshold     smallint NOT NULL DEFAULT 80 CHECK (confidence_threshold BETWEEN 0 AND 100),
  enabled                  boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, intent, platform)
);

-- Comments → Rules → AI settings + Moderation (one row per tenant)
CREATE TABLE comment_settings (
  tenant_id                uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  min_confidence           smallint NOT NULL DEFAULT 70 CHECK (min_confidence BETWEEN 0 AND 100),
  blocked_topics           text[] NOT NULL DEFAULT '{}',
  tone                     text NOT NULL DEFAULT 'friendly' CHECK (tone IN ('friendly', 'professional', 'casual')),
  shadow_mode              boolean NOT NULL DEFAULT true,     -- AI only proposes, changes nothing on the platform
  auto_delete              boolean NOT NULL DEFAULT false,
  delete_confidence        smallint NOT NULL DEFAULT 95 CHECK (delete_confidence BETWEEN 70 AND 100),
  topics                   text[] NOT NULL DEFAULT '{}',      -- tags the AI uses; anything else = "Other"
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (shadow_mode AND auto_delete))
);

CREATE TABLE social_comments (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  post_id                  uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  platform                 text NOT NULL CHECK (platform IN ('instagram', 'facebook', 'tiktok')),
  external_id              text NOT NULL,
  author_handle            text NOT NULL,
  author_name              text,
  author_avatar_url        text,
  body                     text NOT NULL,
  status                   text NOT NULL DEFAULT 'new'
                             CHECK (status IN ('new', 'ai_replied', 'assigned', 'resolved', 'hidden', 'deleted')),
  assignee_member_id       uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  -- The AI's decision
  ai_intent                text CHECK (ai_intent IN ('positive', 'price', 'question', 'order_issue', 'complaint', 'scam', 'vulgar', 'unclear')),
  ai_sentiment             text CHECK (ai_sentiment IN ('positive', 'neutral', 'negative')),
  ai_topic                 text,
  ai_confidence            smallint CHECK (ai_confidence BETWEEN 0 AND 100),
  ai_action                text CHECK (ai_action IN ('public_reply', 'escalate', 'escalate_moderate', 'needs_review')),
  ai_rule_id               uuid REFERENCES comment_rules(id) ON DELETE SET NULL,
  ai_reason                text,
  ai_reply_text            text,
  ai_blocked_topic         text,
  -- A person checked the AI (shadow mode accuracy)
  review_verdict           text CHECK (review_verdict IN ('confirmed', 'corrected')),
  reviewed_by              uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  reviewed_at              timestamptz,
  resolved_at              timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, platform, external_id)
);
CREATE INDEX social_comments_list_idx ON social_comments (tenant_id, status, created_at DESC);
CREATE INDEX social_comments_post_idx ON social_comments (post_id);
CREATE INDEX social_comments_assignee_idx ON social_comments (assignee_member_id) WHERE assignee_member_id IS NOT NULL;

-- Thread under a comment (customer, AI and agent replies)
CREATE TABLE social_comment_replies (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  comment_id               uuid NOT NULL REFERENCES social_comments(id) ON DELETE CASCADE,
  author_kind              text NOT NULL CHECK (author_kind IN ('customer', 'ai', 'agent')),
  author_name              text NOT NULL,
  member_id                uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  body                     text NOT NULL,
  external_id              text,
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX social_comment_replies_comment_idx ON social_comment_replies (comment_id, created_at);

CREATE TABLE social_comment_notes (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  comment_id               uuid NOT NULL REFERENCES social_comments(id) ON DELETE CASCADE,
  author_member_id         uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  body                     text NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================================
-- 12. MY INBOX (NOTIFICATIONS)
-- =====================================================================================
CREATE TABLE notifications (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recipient_member_id      uuid NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
  type                     text NOT NULL CHECK (type IN ('assigned', 'mention', 'new_message', 'sla_missed', 'ai_draft')),
  ticket_id                uuid REFERENCES tickets(id) ON DELETE CASCADE,
  actor_member_id          uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  actor_name               text NOT NULL,                     -- "Sara Iqbal", "Order Desk Bot", "OmniDesk"
  body                     text NOT NULL,
  read_at                  timestamptz,
  snoozed_until            timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_inbox_idx ON notifications (recipient_member_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (recipient_member_id) WHERE read_at IS NULL;  -- red badge


-- =====================================================================================
-- 13. CALLS
-- =====================================================================================
CREATE TABLE calls (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,  -- voice-capable inbox
  ticket_id                uuid REFERENCES tickets(id) ON DELETE SET NULL,
  contact_id               uuid REFERENCES contacts(id) ON DELETE SET NULL,
  member_id                uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  direction                text NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
  status                   text NOT NULL CHECK (status IN ('ringing', 'answered', 'missed', 'voicemail')),
  duration_seconds         integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  recording_storage_key    text,
  transcript               text,
  external_id              text,
  started_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calls_log_idx ON calls (tenant_id, started_at DESC);


-- =====================================================================================
-- 14. CAMPAIGNS (Live chat, SMS, WhatsApp)
-- =====================================================================================
CREATE TABLE campaigns (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type                     text NOT NULL CHECK (type IN ('live_chat', 'sms', 'whatsapp')),
  title                    text NOT NULL,
  inbox_id                 uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  message                  text,                              -- live chat + SMS
  -- Live chat
  sender_member_id         uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  page_url_contains        text,
  delay_seconds            integer CHECK (delay_seconds >= 0),
  business_hours_only      boolean NOT NULL DEFAULT false,
  enabled                  boolean NOT NULL DEFAULT true,
  -- SMS / WhatsApp (one-off send)
  template_id              uuid REFERENCES message_templates(id) ON DELETE SET NULL,
  template_variables       jsonb NOT NULL DEFAULT '[]',       -- values for {{1}}, {{2}} …
  scheduled_at             timestamptz,
  status                   text NOT NULL DEFAULT 'active'
                             CHECK (status IN ('active', 'paused', 'scheduled', 'sending', 'sent', 'failed')),
  created_by               uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (type = 'live_chat' OR scheduled_at IS NOT NULL),
  CHECK (type = 'whatsapp' OR coalesce(trim(message), '') <> '')
);
CREATE INDEX campaigns_due_idx ON campaigns (scheduled_at) WHERE status = 'scheduled';

-- Audience = contacts with any of these labels
CREATE TABLE campaign_audience_labels (
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campaign_id              uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  label_id                 uuid NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (campaign_id, label_id)
);

-- Who got a one-off campaign, and what happened
CREATE TABLE campaign_recipients (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campaign_id              uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id               uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status                   text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'delivered', 'failed')),
  error                    text,
  sent_at                  timestamptz,
  UNIQUE (campaign_id, contact_id)
);


-- =====================================================================================
-- 15. HELP CENTER
-- =====================================================================================
CREATE TABLE portals (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  slug                     text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),   -- public URL, unique everywhere
  custom_domain            citext UNIQUE,                     -- help.abcfashion.pk
  color                    char(7) NOT NULL DEFAULT '#2a78d6' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  header_text              text,
  page_title               text,
  logo_url                 text,
  show_chat_widget         boolean NOT NULL DEFAULT true,
  chat_inbox_id            uuid REFERENCES inboxes(id) ON DELETE SET NULL,  -- which website widget
  locales                  text[] NOT NULL DEFAULT '{en}',
  default_locale           text NOT NULL DEFAULT 'en',
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (default_locale = ANY (locales))
);

CREATE TABLE help_categories (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  portal_id                uuid NOT NULL REFERENCES portals(id) ON DELETE CASCADE,
  locale                   text NOT NULL,
  name                     text NOT NULL,
  slug                     text NOT NULL CHECK (slug ~ '^[a-z0-9-]+$'),
  description              text,
  icon                     text,
  position                 integer NOT NULL DEFAULT 0,
  UNIQUE (portal_id, locale, slug)
);

CREATE TABLE help_articles (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  portal_id                uuid NOT NULL REFERENCES portals(id) ON DELETE CASCADE,
  category_id              uuid REFERENCES help_categories(id) ON DELETE SET NULL,  -- articles stay without a category
  locale                   text NOT NULL,
  title                    text NOT NULL DEFAULT '',
  slug                     text,
  content                  text NOT NULL DEFAULT '',
  status                   text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  author_member_id         uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  views                    integer NOT NULL DEFAULT 0,
  published_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  search                   tsvector GENERATED ALWAYS AS (
                             setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
                             setweight(to_tsvector('simple', coalesce(content, '')), 'B')) STORED,
  CHECK (status = 'draft' OR (length(trim(title)) > 0 AND length(trim(content)) > 0))
);
CREATE UNIQUE INDEX help_articles_slug_uq ON help_articles (portal_id, locale, slug) WHERE slug IS NOT NULL;
CREATE INDEX help_articles_list_idx ON help_articles (portal_id, locale, status);
CREATE INDEX help_articles_search_idx ON help_articles USING gin (search);


-- =====================================================================================
-- 16. SHOPIFY ORDERS (CACHE) & AUDIT LOG
-- =====================================================================================

-- Copy of the customer's Shopify orders for the ticket side panel (Shopify stays the source of truth)
CREATE TABLE shopify_orders (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id               uuid REFERENCES contacts(id) ON DELETE SET NULL,
  shopify_order_id         bigint NOT NULL,
  order_number             text NOT NULL,                     -- "#4821"
  title                    text,                              -- "Black Fleece Hoodie (L)"
  total                    numeric(12, 2) NOT NULL,
  currency                 char(3) NOT NULL,
  status                   text NOT NULL CHECK (status IN ('processing', 'shipped', 'delivered', 'cancelled')),
  tracking_number          text,
  tracking_company         text,
  delivered_at             timestamptz,
  ordered_at               timestamptz NOT NULL,
  raw                      jsonb,                             -- full Shopify payload
  synced_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, shopify_order_id)
);
CREATE INDEX shopify_orders_contact_idx ON shopify_orders (contact_id, ordered_at DESC);
CREATE INDEX shopify_orders_number_idx ON shopify_orders (tenant_id, order_number);

-- Settings → Audit logs (tenant_id NULL = platform action by a Super Admin)
CREATE TABLE audit_logs (
  id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id                uuid REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id            uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_name               text NOT NULL,                     -- kept even if the user is deleted
  action                   text NOT NULL,                     -- 'ticket.assigned', 'inbox.created', 'admin.impersonated' …
  entity_type              text,
  entity_id                uuid,
  changes                  jsonb,                             -- {field: [old, new]}
  ip_address               inet,
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant_idx ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);


-- =====================================================================================
-- 17. ROW LEVEL SECURITY + TRIGGERS
-- =====================================================================================

-- 17a. Every table with tenant_id: only rows of the current tenant can be read or written.
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) '
                   'WITH CHECK (tenant_id = current_tenant_id())', t.table_name);
  END LOOP;
END $$;

-- The tenants table itself: a request only sees its own tenant row
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants USING (id = current_tenant_id()) WITH CHECK (id = current_tenant_id());

-- 17b. updated_at on every table that has it
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'updated_at'
  LOOP
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t.table_name);
  END LOOP;
END $$;

-- 17c. Ticket numbers (#1001, #1002 …) per tenant, no gaps between tenants
CREATE OR REPLACE FUNCTION assign_ticket_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number IS NULL THEN
    UPDATE tenants SET last_ticket_number = last_ticket_number + 1
    WHERE id = NEW.tenant_id
    RETURNING last_ticket_number INTO NEW.number;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER assign_ticket_number BEFORE INSERT ON tickets
FOR EACH ROW EXECUTE FUNCTION assign_ticket_number();

-- 17d. A new message keeps the ticket's "waiting / first reply / last activity" up to date
--      (used by the Unattended view, the first response SLA and Reports)
CREATE OR REPLACE FUNCTION touch_ticket_on_message() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'incoming' THEN
    UPDATE tickets SET waiting_since = coalesce(waiting_since, NEW.created_at), last_activity_at = NEW.created_at
    WHERE id = NEW.ticket_id;
  ELSIF NEW.kind = 'outgoing' THEN
    UPDATE tickets SET waiting_since = NULL, first_replied_at = coalesce(first_replied_at, NEW.created_at),
                       last_activity_at = NEW.created_at
    WHERE id = NEW.ticket_id;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER touch_ticket_on_message AFTER INSERT ON messages
FOR EACH ROW EXECUTE FUNCTION touch_ticket_on_message();


-- =====================================================================================
-- 18. NOTES FOR LATER (not needed on day one)
-- =====================================================================================
--  * Database roles:  omnidesk_app (normal requests, RLS applies) and omnidesk_admin (BYPASSRLS, for
--    Super Admin, migrations and background jobs that work across tenants).
--  * When messages / audit_logs grow very large: partition them by month on created_at.
--  * Stronger cross-tenant safety: composite foreign keys (tenant_id, id) so a row can never point to
--    another tenant's row, even through a bug that bypasses RLS.
--  * Reports: add materialized views (tickets per day, first response times) refreshed by the worker.
