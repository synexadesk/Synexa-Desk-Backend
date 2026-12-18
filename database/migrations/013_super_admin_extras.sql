-- Super Admin extras (like Chatwoot's Super Admin):
-- 1. Platform banners: a notice written by the Super Admin, shown at the top of the app to every logged-in user.
-- 2. Account status history: who suspended / re-activated a store, when and why.

-- A platform table (no tenant_id): the notices belong to the whole installation
CREATE TABLE platform_banners (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message     text NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  level       text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'critical')),
  active      boolean NOT NULL DEFAULT true,
  starts_at   timestamptz,                    -- NULL = from now on
  ends_at     timestamptz,                    -- NULL = until it is switched off
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform_banners TO omnidesk_app;

-- One row for every change of a store's status (active / suspended / deletion_requested)
CREATE TABLE account_status_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  from_status  text,
  to_status    text NOT NULL,
  reason       text,
  changed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_status_history_tenant_idx ON account_status_history (tenant_id, created_at DESC);
GRANT SELECT, INSERT ON account_status_history TO omnidesk_app;

-- Same store rule as every other store table: a store only sees its own rows
ALTER TABLE account_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_status_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON account_status_history
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
