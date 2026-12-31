-- The AI can SUGGEST an order action (cancel, refund). A person approves it with one click; only then does the real Shopify code run.
--   cancel_order_mode / refund_order_mode on the assistant:  off = the AI does not get the tool,  approval = it suggests, a person approves
--   (an "auto" mode with limits can be added later by widening the check)
ALTER TABLE captain_assistants
  ADD COLUMN cancel_order_mode text NOT NULL DEFAULT 'approval' CHECK (cancel_order_mode IN ('off', 'approval')),
  ADD COLUMN refund_order_mode text NOT NULL DEFAULT 'approval' CHECK (refund_order_mode IN ('off', 'approval'));

CREATE TABLE ai_action_proposals (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id            uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  assistant_id         uuid REFERENCES captain_assistants(id) ON DELETE SET NULL,
  action               text NOT NULL CHECK (action IN ('cancel_order', 'refund_order')),
  order_id             text NOT NULL,              -- Shopify's order id
  order_number         text NOT NULL,              -- "#1003"
  amount               numeric(12, 2),             -- refund only: null = the whole order
  currency             text,
  reason               text NOT NULL DEFAULT '',   -- why the AI suggests it (shown to the person)
  status               text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'dismissed', 'failed')),
  decided_by_member_id uuid REFERENCES tenant_members(id) ON DELETE SET NULL,
  decided_at           timestamptz,
  result_message       text,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_action_proposals_ticket_idx ON ai_action_proposals (ticket_id, created_at DESC);
-- the same suggestion is not made twice while it is still waiting
CREATE UNIQUE INDEX ai_action_proposals_waiting_uq ON ai_action_proposals (ticket_id, action, order_id) WHERE status = 'waiting';

ALTER TABLE ai_action_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_action_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_action_proposals USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_action_proposals TO omnidesk_app;
