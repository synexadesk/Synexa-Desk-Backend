-- =====================================================================================
-- 004. Channels: connect inboxes to WhatsApp, Instagram, Messenger, Email, SMS, Telegram,
--      Shopify and the website widget.
-- =====================================================================================

-- Which provider account belongs to which inbox:
--   whatsapp → phone_number_id      messenger → page id      instagram → instagram account id
--   telegram → bot id               sms → phone number       email → the address we receive on
--   web → public widget token       shopify → shop domain (abc.myshopify.com)
ALTER TABLE inboxes
  ADD COLUMN channel_key text,
  ADD COLUMN connection_status text NOT NULL DEFAULT 'pending'
    CHECK (connection_status IN ('pending', 'connected', 'error', 'disconnected')),
  ADD COLUMN last_error text;

-- One provider account can be connected to only one inbox (in all of OmniDesk)
CREATE UNIQUE INDEX inboxes_channel_key_uq ON inboxes (channel_type, channel_key) WHERE channel_key IS NOT NULL;

-- Status updates (delivered / read) find the message by the provider's message id
CREATE INDEX messages_external_idx ON messages (external_id) WHERE external_id IS NOT NULL;

-- Every webhook we receive, raw. Stops the same event from being handled twice.
-- A system table: only the webhook code uses it (it has no tenant_id, the store is not known yet).
CREATE TABLE webhook_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider     text NOT NULL,                 -- whatsapp, meta, telegram, twilio, email, shopify
  external_id  text NOT NULL,                 -- the provider's id for this event
  inbox_id     uuid REFERENCES inboxes(id) ON DELETE SET NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'failed', 'ignored')),
  error        text,
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_events TO omnidesk_app;

-- "Which inbox and which store is this?"  Used by webhooks and the widget: they have no logged-in
-- user, so normal store rules would hide every inbox. Returns only the two ids, nothing else.
CREATE FUNCTION find_inbox_by_key(p_channels text[], p_key text)
RETURNS TABLE (inbox_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, tenant_id FROM inboxes
  WHERE channel_type = ANY (p_channels) AND channel_key = p_key
$$;
REVOKE ALL ON FUNCTION find_inbox_by_key(text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_inbox_by_key(text[], text) TO omnidesk_app;

-- Email inboxes that read a mailbox over IMAP (the poller checks them every minute)
CREATE FUNCTION email_inboxes_to_poll()
RETURNS TABLE (inbox_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.inbox_id, s.tenant_id FROM inbox_email_settings s
  JOIN inboxes i ON i.id = s.inbox_id
  WHERE s.imap_enabled AND i.connection_status <> 'disconnected'
$$;
REVOKE ALL ON FUNCTION email_inboxes_to_poll() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_inboxes_to_poll() TO omnidesk_app;

-- Keep Supabase's public REST API away from the new objects too (see 003)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON webhook_events FROM anon, authenticated;
    REVOKE ALL ON FUNCTION find_inbox_by_key(text[], text) FROM anon, authenticated;
    REVOKE ALL ON FUNCTION email_inboxes_to_poll() FROM anon, authenticated;
  END IF;
END $$;
