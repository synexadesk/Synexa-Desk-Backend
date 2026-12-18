-- =====================================================================================
-- Demo data for development (same people, inboxes and tickets as the frontend demo).
-- Every demo login uses the password:  password123
-- Two stores: ABC Fashion (main demo) and Acme Retail (only to prove stores can't see each other).
-- Fixed ids make the data easy to point at in tests and in the API.
-- =====================================================================================

-- ---------- Stores ----------
INSERT INTO tenants (id, name, slug, plan, features, shopify_domain, support_email) VALUES
  ('11111111-1111-1111-1111-111111111111', 'ABC Fashion', 'abc-fashion', 'shopify_plus',
   '{captain,comments,campaigns,help_center,calls}', 'abcfashion.myshopify.com', 'support@abcfashion.pk'),
  ('22222222-2222-2222-2222-222222222222', 'Acme Retail', 'acme-retail', 'shopify',
   '{captain}', 'acme-retail.myshopify.com', 'help@acmeretail.com');

-- ---------- People who can log in (password: password123) ----------
INSERT INTO users (id, email, name, is_super_admin, password_hash) VALUES
  ('a0000000-0000-0000-0000-000000000001', 'alex@abcfashion.pk', 'Alex Mercer', true,
   'scrypt$a1b2c3d4e5f60718293a4b5c6d7e8f90$bd2a0d77b0b3bb3fb91967ef947b311b65783ebacd8eaaa0b773bee021252e0c186602982b6ef9824ffdac2449f9d5f9bdc892479778e2d6c2c9e748927e4c12'),
  ('a0000000-0000-0000-0000-000000000002', 'ali@abcfashion.pk', 'Ali Hassan', false,
   'scrypt$a1b2c3d4e5f60718293a4b5c6d7e8f90$bd2a0d77b0b3bb3fb91967ef947b311b65783ebacd8eaaa0b773bee021252e0c186602982b6ef9824ffdac2449f9d5f9bdc892479778e2d6c2c9e748927e4c12'),
  ('a0000000-0000-0000-0000-000000000003', 'sara@abcfashion.pk', 'Sara Iqbal', false,
   'scrypt$a1b2c3d4e5f60718293a4b5c6d7e8f90$bd2a0d77b0b3bb3fb91967ef947b311b65783ebacd8eaaa0b773bee021252e0c186602982b6ef9824ffdac2449f9d5f9bdc892479778e2d6c2c9e748927e4c12'),
  ('a0000000-0000-0000-0000-000000000004', 'usman@abcfashion.pk', 'Usman Ali', false,
   'scrypt$a1b2c3d4e5f60718293a4b5c6d7e8f90$bd2a0d77b0b3bb3fb91967ef947b311b65783ebacd8eaaa0b773bee021252e0c186602982b6ef9824ffdac2449f9d5f9bdc892479778e2d6c2c9e748927e4c12'),
  ('a0000000-0000-0000-0000-000000000005', 'hira@abcfashion.pk', 'Hira Shah', false, NULL),   -- invited, no password yet
  ('a0000000-0000-0000-0000-000000000006', 'omar@acmeretail.com', 'Omar Farooq', false,
   'scrypt$a1b2c3d4e5f60718293a4b5c6d7e8f90$bd2a0d77b0b3bb3fb91967ef947b311b65783ebacd8eaaa0b773bee021252e0c186602982b6ef9824ffdac2449f9d5f9bdc892479778e2d6c2c9e748927e4c12');

-- ---------- Agents (a user inside a store). Alex works in both stores. ----------
INSERT INTO tenant_members (id, tenant_id, user_id, role, availability, invitation_accepted_at) VALUES
  ('b1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', 'administrator', 'online', now()),
  ('b1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000002', 'agent', 'busy', now()),
  ('b1000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000003', 'agent', 'online', now()),
  ('b1000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000004', 'agent', 'offline', now()),
  ('b1000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000005', 'agent', 'offline', NULL),
  ('b2000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'a0000000-0000-0000-0000-000000000001', 'administrator', 'online', now()),
  ('b2000000-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 'a0000000-0000-0000-0000-000000000006', 'administrator', 'online', now());

-- ---------- Teams (ABC Fashion) ----------
INSERT INTO teams (id, tenant_id, name, description, allow_auto_assign) VALUES
  ('c1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Support', 'General questions and first replies', true),
  ('c1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Shipping', 'Deliveries, tracking and address changes', true),
  ('c1000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Returns', 'Exchanges, returns and damaged items', true),
  ('c1000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Billing', 'Payments and refunds', false),
  ('c1000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'Sales', 'Pre-sale and wholesale questions', true);

INSERT INTO team_members (tenant_id, team_id, member_id) VALUES
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', 'b1000000-0000-0000-0000-000000000001'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', 'b1000000-0000-0000-0000-000000000002'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', 'b1000000-0000-0000-0000-000000000003'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000002', 'b1000000-0000-0000-0000-000000000001'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000002', 'b1000000-0000-0000-0000-000000000003'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000003', 'b1000000-0000-0000-0000-000000000002'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000004', 'b1000000-0000-0000-0000-000000000004'),
  ('11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000005', 'b1000000-0000-0000-0000-000000000001');

-- ---------- Labels (ABC Fashion) ----------
INSERT INTO labels (tenant_id, title, description, color, show_in_sidebar) VALUES
  ('11111111-1111-1111-1111-111111111111', 'shipping', 'Delivery and tracking questions', '#2a78d6', true),
  ('11111111-1111-1111-1111-111111111111', 'returns', 'Exchanges and returns', '#eb6834', true),
  ('11111111-1111-1111-1111-111111111111', 'billing', 'Payment problems and refunds', '#e34948', true),
  ('11111111-1111-1111-1111-111111111111', 'presale', 'Questions before buying', '#1baf7a', false),
  ('11111111-1111-1111-1111-111111111111', 'vip', 'Top customers', '#6250d6', true),
  ('11111111-1111-1111-1111-111111111111', 'ai-review', 'Captain drafts waiting for review', '#c98a10', true);

-- ---------- Custom attributes ----------
INSERT INTO custom_attribute_definitions (tenant_id, applies_to, display_name, key, value_type, list_values) VALUES
  ('11111111-1111-1111-1111-111111111111', 'contact', 'Customer tier', 'customer_tier', 'list', '{Bronze,Silver,Gold}'),
  ('11111111-1111-1111-1111-111111111111', 'ticket', 'Order number', 'order_number', 'text', '{}');

-- ---------- SLA policies ----------
INSERT INTO sla_policies (id, tenant_id, name, description, first_response_minutes, next_response_minutes, resolution_minutes) VALUES
  ('5a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Standard', 'Every ticket', 60, 240, 1440),
  ('5a000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'VIP customers', 'Customers with the vip label', 15, 60, 480);

-- ---------- Captain assistants ----------
INSERT INTO captain_assistants (id, tenant_id, name, description, product_name, review_enabled, reviewer_member_id, handoff_message) VALUES
  ('d1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'ABC Fashion Helper',
   'Answers product, size, price and delivery questions.', 'ABC Fashion online store', false, NULL,
   'Let me connect you with someone from our team. They''ll reply here shortly.'),
  ('d1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Order Desk Bot',
   'Handles order status and return requests by email.', 'ABC Fashion orders', true, 'b1000000-0000-0000-0000-000000000001',
   'Our team will take it from here.');

-- ---------- Inboxes (channels) ----------
INSERT INTO inboxes (id, tenant_id, name, channel_type, assistant_id, config) VALUES
  ('e1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'WhatsApp', 'whatsapp', 'd1000000-0000-0000-0000-000000000001', '{"phoneNumber": "+92 300 1112233"}'),
  ('e1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Instagram DM', 'instagram', 'd1000000-0000-0000-0000-000000000001', '{"account": "@abcfashion.pk"}'),
  ('e1000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Facebook Messenger', 'messenger', NULL, '{"page": "ABC Fashion"}'),
  ('e1000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Website chat widget', 'web', 'd1000000-0000-0000-0000-000000000001', '{"websiteName": "ABC Fashion", "domain": "abcfashion.pk"}'),
  ('e1000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'Email', 'email', 'd1000000-0000-0000-0000-000000000002', '{"email": "support@abcfashion.pk"}'),
  ('e1000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'Shopify chat', 'shopify', NULL, '{"storeUrl": "abcfashion.myshopify.com"}'),
  ('e1000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'SMS', 'sms', NULL, '{"phoneNumber": "+92 321 5550100"}'),
  ('e2000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Website chat', 'web', NULL, '{"domain": "acmeretail.com"}');

INSERT INTO inbox_members (tenant_id, inbox_id, member_id)
SELECT '11111111-1111-1111-1111-111111111111', i.id, m.id
FROM inboxes i CROSS JOIN tenant_members m
WHERE i.tenant_id = '11111111-1111-1111-1111-111111111111' AND m.tenant_id = i.tenant_id AND m.invitation_accepted_at IS NOT NULL;

-- ---------- Companies & contacts ----------
INSERT INTO companies (id, tenant_id, name, domain) VALUES
  ('c9000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Noor Boutique', 'noorboutique.pk');

INSERT INTO contacts (id, tenant_id, company_id, name, email, phone, city, country, custom_attributes, total_spent) VALUES
  ('f1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', NULL, 'Ahmed Khan', 'ahmed.khan@gmail.com', '+92 300 8492019', 'Lahore', 'Pakistan', '{"customer_tier": "Gold"}', 24500),
  ('f1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', NULL, 'Sara Ahmed', 'sara.ahmed@outlook.com', '+92 321 4455667', 'Karachi', 'Pakistan', '{}', 8200),
  ('f1000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', NULL, 'Hamza Tariq', 'hamza.tariq@gmail.com', '+92 333 9876543', 'Islamabad', 'Pakistan', '{}', 2400),
  ('f1000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', NULL, 'Ali Raza', 'ali.raza@yahoo.com', '+92 345 1122334', 'Lahore', 'Pakistan', '{}', 5100),
  ('f1000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'c9000000-0000-0000-0000-000000000001', 'Fatima Noor', 'fatima@noorboutique.pk', '+92 300 7788990', 'Karachi', 'Pakistan', '{}', 0),
  ('f2000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', NULL, 'John Carter', 'john.carter@example.com', '+1 570 555 0101', 'Austin', 'USA', '{}', 120);

INSERT INTO contact_labels (tenant_id, contact_id, label_id)
SELECT '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', id FROM labels
WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND title IN ('vip', 'shipping');

INSERT INTO contact_notes (tenant_id, contact_id, author_member_id, body) VALUES
  ('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', 'b1000000-0000-0000-0000-000000000003', 'Prefers WhatsApp over email. Ordered 6 times this year.');

-- ---------- Tickets (numbers #1001, #1002 … come from the trigger) ----------
INSERT INTO tickets (id, tenant_id, inbox_id, contact_id, subject, status, priority, type, assignee_member_id, assigned_to_ai, team_id, sla_policy_id, order_number, created_at) VALUES
  ('71000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'e1000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001',
   'Where is my order #4821?', 'open', 'high', 'problem', 'b1000000-0000-0000-0000-000000000001', false, 'c1000000-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000002', '#4821', now() - interval '20 minutes'),
  ('71000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'e1000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000002',
   'Exchange denim jacket for size L', 'open', 'normal', 'question', 'b1000000-0000-0000-0000-000000000001', false, 'c1000000-0000-0000-0000-000000000003', '5a000000-0000-0000-0000-000000000001', NULL, now() - interval '15 minutes'),
  ('71000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'e1000000-0000-0000-0000-000000000006', 'f1000000-0000-0000-0000-000000000003',
   'Is the 50ml hyaluronic serum in stock?', 'new', 'normal', 'question', NULL, true, 'c1000000-0000-0000-0000-000000000005', '5a000000-0000-0000-0000-000000000001', NULL, now() - interval '12 minutes'),
  ('71000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'e1000000-0000-0000-0000-000000000003', 'f1000000-0000-0000-0000-000000000004',
   'Payment failed but amount was deducted', 'new', 'urgent', 'incident', NULL, false, 'c1000000-0000-0000-0000-000000000004', '5a000000-0000-0000-0000-000000000001', '#5102', now() - interval '35 minutes'),
  ('71000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'e1000000-0000-0000-0000-000000000005', 'f1000000-0000-0000-0000-000000000005',
   'Bulk order discount for 20 hoodies', 'new', 'normal', 'question', NULL, false, 'c1000000-0000-0000-0000-000000000005', '5a000000-0000-0000-0000-000000000001', NULL, now() - interval '6 minutes'),
  ('72000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'e2000000-0000-0000-0000-000000000001', 'f2000000-0000-0000-0000-000000000001',
   'Refund for a damaged lamp', 'open', 'normal', 'problem', 'b2000000-0000-0000-0000-000000000006', false, NULL, NULL, NULL, now() - interval '1 hour');

UPDATE tickets SET first_response_due_at = created_at + interval '1 hour' WHERE tenant_id = '11111111-1111-1111-1111-111111111111';

INSERT INTO ticket_labels (tenant_id, ticket_id, label_id)
SELECT l.tenant_id, t.ticket_id, l.id
FROM (VALUES ('71000000-0000-0000-0000-000000000001'::uuid, 'shipping'), ('71000000-0000-0000-0000-000000000002'::uuid, 'returns'),
             ('71000000-0000-0000-0000-000000000003'::uuid, 'presale'), ('71000000-0000-0000-0000-000000000004'::uuid, 'billing'),
             ('71000000-0000-0000-0000-000000000005'::uuid, 'ai-review')) AS t(ticket_id, title)
JOIN labels l ON l.title = t.title AND l.tenant_id = '11111111-1111-1111-1111-111111111111';

-- ---------- Messages (the trigger keeps "waiting since" and "first replied" up to date) ----------
INSERT INTO messages (tenant_id, ticket_id, kind, sender_type, sender_contact_id, sender_member_id, sender_assistant_id, sender_name, content, created_at) VALUES
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000001', 'incoming', 'contact', 'f1000000-0000-0000-0000-000000000001', NULL, NULL, 'Ahmed Khan',
   'Hi, I placed an order three days ago for the Black Fleece Hoodie. Where is my order #4821? I haven''t received tracking yet.', now() - interval '20 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000001', 'note', 'member', NULL, 'b1000000-0000-0000-0000-000000000001', NULL, 'Alex Mercer',
   'Checked TCS portal – parcel is at the Lahore hub.', now() - interval '2 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000002', 'incoming', 'contact', 'f1000000-0000-0000-0000-000000000002', NULL, NULL, 'Sara Ahmed',
   'Hello! I want to exchange my denim jacket for size L.', now() - interval '15 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000002', 'outgoing', 'member', NULL, 'b1000000-0000-0000-0000-000000000001', NULL, 'Alex Mercer',
   'Sure Sara! We have booked a TCS reverse pickup for tomorrow. Please keep the tags on the jacket.', now() - interval '10 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000003', 'incoming', 'contact', 'f1000000-0000-0000-0000-000000000003', NULL, NULL, 'Hamza Tariq',
   'Is the 50ml Hyaluronic Serum in stock?', now() - interval '12 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000004', 'incoming', 'contact', 'f1000000-0000-0000-0000-000000000004', NULL, NULL, 'Ali Raza',
   'My card payment failed but the money was deducted. Order #5102.', now() - interval '35 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000005', 'incoming', 'contact', 'f1000000-0000-0000-0000-000000000005', NULL, NULL, 'Fatima Noor',
   'Hi, I run a boutique in Karachi. Can I get a discount if I order 20 black hoodies?', now() - interval '6 minutes'),
  ('11111111-1111-1111-1111-111111111111', '71000000-0000-0000-0000-000000000005', 'ai_draft', 'assistant', NULL, NULL, 'd1000000-0000-0000-0000-000000000002', 'Order Desk Bot',
   'Thanks Fatima! 20 black hoodies is a wholesale order, so our sales team will share the price and delivery date. They will reply here shortly.', now() - interval '5 minutes'),
  ('22222222-2222-2222-2222-222222222222', '72000000-0000-0000-0000-000000000001', 'incoming', 'contact', 'f2000000-0000-0000-0000-000000000001', NULL, NULL, 'John Carter',
   'My lamp arrived broken. Can I get a refund?', now() - interval '1 hour');

INSERT INTO ai_drafts (message_id, tenant_id, ticket_id, assistant_id, status, reviewer_member_id)
SELECT id, tenant_id, ticket_id, sender_assistant_id, 'waiting', 'b1000000-0000-0000-0000-000000000001'
FROM messages WHERE kind = 'ai_draft' AND ticket_id = '71000000-0000-0000-0000-000000000005';

-- ---------- Canned responses ----------
INSERT INTO canned_responses (tenant_id, short_code, content) VALUES
  ('11111111-1111-1111-1111-111111111111', 'tracking', 'You can track your order with the link we sent by SMS and email. Share your order number and we will check it for you.'),
  ('11111111-1111-1111-1111-111111111111', 'exchange', 'Exchanges are free within 7 days of delivery. Please keep the tags on and we will book a pickup.'),
  ('11111111-1111-1111-1111-111111111111', 'cod', 'Yes, cash on delivery is available all over Pakistan.'),
  ('11111111-1111-1111-1111-111111111111', 'thanks', 'Thank you for shopping with ABC Fashion! Let us know if there is anything else we can help with.');

-- ---------- My Inbox notifications for Alex ----------
INSERT INTO notifications (tenant_id, recipient_member_id, type, ticket_id, actor_name, body) VALUES
  ('11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0000-000000000001', 'ai_draft', '71000000-0000-0000-0000-000000000005', 'Order Desk Bot', 'A Captain reply is waiting for your review'),
  ('11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0000-000000000001', 'assigned', '71000000-0000-0000-0000-000000000001', 'Sara Iqbal', 'Assigned this ticket to you');
