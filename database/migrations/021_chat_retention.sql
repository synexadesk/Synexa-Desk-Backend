-- Settings → Account → "Delete finished chats after N days" (0 = off, the default: nothing is deleted).
-- Once a day the API deletes the solved / closed chats of a store whose last activity is older than that
-- (their messages and files go with them), and the customers of those chats who have no chat left.
-- Shopify orders are not touched (the app keeps no copy of them).
ALTER TABLE tenants
  ADD COLUMN chat_retention_days integer NOT NULL DEFAULT 0
  CHECK (chat_retention_days = 0 OR chat_retention_days BETWEEN 30 AND 3650);

-- The finished chats that are past their store's retention. The API can't see other stores' rows (RLS),
-- so this only returns ids; the deleting is done per store, with RLS on (same idea as tickets_to_auto_resolve, migration 008).
CREATE FUNCTION tickets_past_retention()
RETURNS TABLE (tenant_id uuid, ticket_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.tenant_id, t.id FROM tickets t
  JOIN tenants s ON s.id = t.tenant_id
  WHERE s.chat_retention_days > 0
    AND t.status IN ('solved', 'closed')
    AND t.last_activity_at < now() - make_interval(days => s.chat_retention_days)
  LIMIT 500
$$;

REVOKE ALL ON FUNCTION tickets_past_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tickets_past_retention() TO omnidesk_app;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION tickets_past_retention() FROM anon, authenticated;
  END IF;
END $$;
