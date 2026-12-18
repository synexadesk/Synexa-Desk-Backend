-- =====================================================================================
-- 006. One-time links sent by email: "accept your invite" and "reset your password".
-- Only a hash of the link's token is saved (like passwords), and each link works once.
-- =====================================================================================

CREATE TABLE user_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('invite', 'password_reset')),
  token_hash  text NOT NULL UNIQUE,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,   -- invite: the store they were invited to
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_tokens_user_idx ON user_tokens (user_id, purpose);

GRANT SELECT, INSERT, UPDATE, DELETE ON user_tokens TO omnidesk_app;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON user_tokens FROM anon, authenticated;
  END IF;
END $$;
