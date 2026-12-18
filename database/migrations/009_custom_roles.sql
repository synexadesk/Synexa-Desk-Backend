-- Custom roles (Settings → Custom roles): an agent with a custom role only gets that role's permissions.
-- my_tenants() runs on every request, so it now also returns those permissions
-- (NULL = no custom role: the plain Administrator / Agent rules apply).

DROP FUNCTION my_tenants(uuid);

CREATE FUNCTION my_tenants(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, tenant_name text, member_id uuid, role text, permissions text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.name, m.id, m.role, r.permissions
  FROM tenant_members m
  JOIN tenants t ON t.id = m.tenant_id
  LEFT JOIN custom_roles r ON r.id = m.custom_role_id AND m.role = 'agent'  -- administrators can do everything
  WHERE m.user_id = p_user_id AND t.status = 'active'
  ORDER BY t.name
$$;

REVOKE ALL ON FUNCTION my_tenants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_tenants(uuid) TO omnidesk_app;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION my_tenants(uuid) FROM anon, authenticated;
  END IF;
END $$;
