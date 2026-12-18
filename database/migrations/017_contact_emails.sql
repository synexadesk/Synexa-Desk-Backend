-- A customer can have several emails (the one they write from, and the ones they tell us in chat).
-- Orders are looked up in Shopify per email. Only the emails matter here; the main one stays in contacts.email.
--   is_default      the email used when the customer asks about an order and gives no email
--   default_chosen  the customer (or an agent) really chose it; false = it is only the first email, we may still ask
--   verified        Shopify has an order for this email
--   asked_at        when we asked "which email should be your default?" (a new email is asked once)
CREATE TABLE contact_emails (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id     uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  email          text NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  is_default     boolean NOT NULL DEFAULT false,
  default_chosen boolean NOT NULL DEFAULT false,
  verified       boolean NOT NULL DEFAULT false,
  asked_at       timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contact_id, email)
);
CREATE INDEX contact_emails_contact_idx ON contact_emails (contact_id, created_at);

ALTER TABLE contact_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_emails FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON contact_emails USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_emails TO omnidesk_app;
