-- Messages OmniDesk sends by itself (greeting, away message, CSAT link, auto-resolve text) are not a reply:
-- they must not count as the "first reply" (Reports, SLA) or stop "the customer is waiting".
-- Before: every outgoing message did. Now only a person's reply (member) or Captain's (assistant) does.

CREATE OR REPLACE FUNCTION touch_ticket_on_message() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'incoming' THEN
    UPDATE tickets SET waiting_since = coalesce(waiting_since, NEW.created_at), last_activity_at = NEW.created_at
    WHERE id = NEW.ticket_id;
  ELSIF NEW.kind = 'outgoing' AND NEW.sender_type IN ('member', 'assistant') THEN
    UPDATE tickets SET waiting_since = NULL, first_replied_at = coalesce(first_replied_at, NEW.created_at),
                       last_activity_at = NEW.created_at
    WHERE id = NEW.ticket_id;
  ELSIF NEW.kind = 'outgoing' THEN
    UPDATE tickets SET last_activity_at = NEW.created_at WHERE id = NEW.ticket_id;
  END IF;
  RETURN NEW;
END $$;
