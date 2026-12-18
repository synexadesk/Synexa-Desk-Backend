-- Settings → Integrations → Webhooks
-- 1. Each webhook remembers how its last call went, so the admin can see if their server answers.
-- 2. The URL may also be http:// in the database: the API only allows that while developing / testing
--    (ALLOW_PRIVATE_WEBHOOK_URLS=true). In production the API still insists on https:// and a public address.

ALTER TABLE webhooks
  ADD COLUMN last_result  text,          -- e.g. "200 OK" or "Error: timeout"
  ADD COLUMN last_sent_at timestamptz;

ALTER TABLE webhooks DROP CONSTRAINT webhooks_url_check;
ALTER TABLE webhooks ADD CONSTRAINT webhooks_url_check CHECK (url ~ '^https?://');
