-- =====================================================================================
-- 003 — Only the OmniDesk API may read or change this data
-- =====================================================================================
-- Supabase publishes the "public" schema through its own REST API, using the roles
-- "anon" and "authenticated" (anyone holding the project's anon key).
-- OmniDesk data must only go through the OmniDesk API, so those roles get no rights here.
-- (On a plain Postgres without these roles, this file does nothing.)

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;

    -- the same for tables that later migrations create
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
  END IF;
END $$;
