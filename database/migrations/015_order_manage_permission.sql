-- Shopify order actions (cancel, refund, change address, duplicate, create order) need a permission:
-- administrators always have it, a custom role gets it by adding "order_manage".
-- The list of allowed permissions of a custom role is checked by the database, so it must learn the new word.
ALTER TABLE custom_roles DROP CONSTRAINT custom_roles_permissions_check;
ALTER TABLE custom_roles ADD CONSTRAINT custom_roles_permissions_check
  CHECK (cardinality(permissions) > 0
    AND permissions <@ ARRAY['conversation_manage', 'conversation_unassigned_manage', 'conversation_participating_manage',
                             'contact_manage', 'report_manage', 'knowledge_base_manage', 'order_manage']);
