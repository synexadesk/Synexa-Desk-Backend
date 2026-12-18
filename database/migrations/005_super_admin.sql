-- =====================================================================================
-- 005. Super Admin (like Chatwoot's /super_admin): the whole installation, all stores.
--
-- The API user (omnidesk_app) may only see ONE store at a time (Row Level Security).
-- Super Admin needs numbers and lists across ALL stores, so these few functions run as the
-- database owner. They only return counts and account rows; the API only calls them on
-- routes that check users.is_super_admin first.
-- =====================================================================================

-- Dashboard: how big is the installation?
CREATE FUNCTION sa_platform_stats()
RETURNS TABLE (accounts bigint, users bigint, inboxes bigint, tickets bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (SELECT count(*) FROM tenants), (SELECT count(*) FROM users),
         (SELECT count(*) FROM inboxes), (SELECT count(*) FROM tickets)
$$;

-- Dashboard chart: new tickets per day (all stores)
CREATE FUNCTION sa_tickets_per_day(p_days int)
RETURNS TABLE (day date, tickets bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d::date, count(t.id)
  FROM generate_series(current_date - (p_days - 1), current_date, interval '1 day') AS d
  LEFT JOIN tickets t ON t.created_at::date = d::date
  GROUP BY d
  ORDER BY d
$$;

-- Accounts list: every store with its size
CREATE FUNCTION sa_accounts(p_search text)
RETURNS TABLE (id uuid, account_number bigint, name text, slug text, status text, plan text, features text[],
               created_at timestamptz, members bigint, inboxes bigint, tickets bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.account_number, t.name, t.slug, t.status, t.plan, t.features, t.created_at,
         (SELECT count(*) FROM tenant_members m WHERE m.tenant_id = t.id),
         (SELECT count(*) FROM inboxes i WHERE i.tenant_id = t.id),
         (SELECT count(*) FROM tickets k WHERE k.tenant_id = t.id)
  FROM tenants t
  WHERE p_search IS NULL OR t.name ILIKE '%' || p_search || '%' OR t.slug ILIKE '%' || p_search || '%'
  ORDER BY t.created_at DESC
$$;

-- A user's stores, also suspended ones (my_tenants() only lists active stores)
CREATE FUNCTION sa_user_memberships(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, tenant_name text, tenant_status text, member_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.name, t.status, m.id, m.role
  FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id
  ORDER BY t.name
$$;

-- Monitor → Instance health: webhooks of the last 24 hours, by result
CREATE FUNCTION sa_webhook_health()
RETURNS TABLE (status text, events bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT status, count(*) FROM webhook_events WHERE received_at > now() - interval '24 hours' GROUP BY status
$$;

DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['sa_platform_stats()', 'sa_tickets_per_day(int)', 'sa_accounts(text)',
                            'sa_user_memberships(uuid)', 'sa_webhook_health()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO omnidesk_app', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', fn);
    END IF;
  END LOOP;
END $$;

-- Agent bots (Chatwoot: Super Admin → Agent Bots): bots for the whole installation.
-- A bot gets the messages of the inboxes it is added to by webhook, and answers with its own token.
CREATE TABLE agent_bots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  description   text,
  outgoing_url  text NOT NULL CHECK (outgoing_url ~ '^https://'),  -- where OmniDesk sends the messages
  token_hash    text NOT NULL UNIQUE,                               -- the bot's API token (only the hash)
  token_prefix  text NOT NULL,                                      -- "omd_bot_7f3k" (to recognise it)
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_bots TO omnidesk_app;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON agent_bots FROM anon, authenticated;
  END IF;
END $$;
