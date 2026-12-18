-- Demo: give the two website widgets and the Shopify chat their keys, so the widget works right away.
-- (WhatsApp, Instagram, Messenger, Email and SMS stay "pending" until real keys are added in Settings → Inboxes.)
UPDATE inboxes SET channel_key = 'web_demo_abcfashion', connection_status = 'connected'
WHERE id = 'e1000000-0000-0000-0000-000000000004';

UPDATE inboxes SET channel_key = 'web_demo_acmeretail', connection_status = 'connected'
WHERE id = 'e2000000-0000-0000-0000-000000000001';

UPDATE inboxes SET channel_key = 'abcfashion.myshopify.com', connection_status = 'connected'
WHERE id = 'e1000000-0000-0000-0000-000000000006';
