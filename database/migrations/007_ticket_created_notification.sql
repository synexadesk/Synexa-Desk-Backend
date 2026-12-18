-- "A new ticket is created" (Profile settings → Notifications) gets its own notification type.
-- Everyone who works on the inbox gets it (in My Inbox and/or by email, as they chose).

ALTER TABLE notifications DROP CONSTRAINT notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('ticket_created', 'assigned', 'mention', 'new_message', 'sla_missed', 'ai_draft'));
