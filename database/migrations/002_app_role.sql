-- =====================================================================================
-- 002 — The database user the API connects as
-- =====================================================================================
-- The API never connects as the admin ("postgres"). It connects as omnidesk_app, which is a
-- normal user, so Row Level Security (see 001, section 17) always applies to it:
-- every request only sees the rows of its own store.
--
-- The password comes from init.sh (APP_DB_PASSWORD in .env).

CREATE ROLE omnidesk_app LOGIN PASSWORD :'app_password';

GRANT USAGE ON SCHEMA public TO omnidesk_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO omnidesk_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO omnidesk_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO omnidesk_app;

-- Tables added by later migrations get the same rights automatically
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO omnidesk_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO omnidesk_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO omnidesk_app;


-- At login we must show "which stores can this person open?". That crosses stores, so normal
-- queries can't do it (RLS). This one small function can: it only returns the stores of the
-- person asked about, and only their name and role.
CREATE OR REPLACE FUNCTION my_tenants(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, tenant_name text, member_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.name, m.id, m.role
  FROM tenant_members m
  JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id AND t.status = 'active'
  ORDER BY t.name
$$;

-- Only the API may call it (Postgres lets everyone run new functions by default)
REVOKE ALL ON FUNCTION my_tenants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_tenants(uuid) TO omnidesk_app;
