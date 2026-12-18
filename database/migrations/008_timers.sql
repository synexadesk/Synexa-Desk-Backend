-- Things that happen by themselves (the API checks every minute, for all stores):
--   * SLA: a target whose time is up → "missed" + a notification
--   * Auto-resolve: tickets with no activity for N days (Settings → Account) → solved
-- The API can't see other stores' rows (RLS), so these two functions only return ids;
-- the work itself is done per store, with RLS on.

-- SLA targets that are late now. Reply targets only count while the ticket waits on us (new / open);
-- the resolution target counts until the ticket is solved.
CREATE FUNCTION sla_events_overdue()
RETURNS TABLE (tenant_id uuid, event_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.tenant_id, e.id FROM sla_events e
  JOIN tickets t ON t.id = e.ticket_id
  WHERE e.met_at IS NULL AND e.missed_at IS NULL AND e.due_at <= now()
    AND CASE WHEN e.target = 'resolution' THEN t.status NOT IN ('solved', 'closed')
             ELSE t.status IN ('new', 'open') END
  LIMIT 500
$$;

-- Tickets to solve automatically: open or pending, the customer is not waiting on us,
-- and nothing happened for the store's auto_resolve_days (0 = off).
CREATE FUNCTION tickets_to_auto_resolve()
RETURNS TABLE (tenant_id uuid, ticket_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.tenant_id, t.id FROM tickets t
  JOIN tenants s ON s.id = t.tenant_id
  WHERE s.auto_resolve_days > 0
    AND t.status IN ('open', 'pending')
    AND t.waiting_since IS NULL
    AND t.last_activity_at < now() - make_interval(days => s.auto_resolve_days)
  LIMIT 500
$$;

REVOKE ALL ON FUNCTION sla_events_overdue() FROM PUBLIC;
REVOKE ALL ON FUNCTION tickets_to_auto_resolve() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sla_events_overdue() TO omnidesk_app;
GRANT EXECUTE ON FUNCTION tickets_to_auto_resolve() TO omnidesk_app;

-- Faster "which targets are late?" check
CREATE INDEX sla_events_open_idx ON sla_events (due_at) WHERE met_at IS NULL AND missed_at IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION sla_events_overdue() FROM anon, authenticated;
    REVOKE ALL ON FUNCTION tickets_to_auto_resolve() FROM anon, authenticated;
  END IF;
END $$;
