-- v2: the 2.5 second wait before the AI answers lives in the API's memory, so a restart can lose it.
-- On start the API asks for customer messages the AI never answered: per chat that the AI owns, the newest customer
-- message since p_since, when no AI run exists for it. Works across stores, like sla_events_overdue().
CREATE FUNCTION captain_unanswered_messages(p_since timestamptz)
RETURNS TABLE (tenant_id uuid, ticket_id uuid, message_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT latest.tenant_id, latest.ticket_id, latest.message_id FROM (
    SELECT DISTINCT ON (m.ticket_id) m.tenant_id, m.ticket_id, m.id AS message_id
    FROM messages m
    JOIN tickets t ON t.id = m.ticket_id
    WHERE m.kind = 'incoming' AND m.sender_type = 'contact' AND m.created_at >= p_since
      AND t.assigned_to_ai AND t.assignee_member_id IS NULL
    ORDER BY m.ticket_id, m.created_at DESC
  ) latest
  WHERE NOT EXISTS (SELECT 1 FROM captain_runs r WHERE r.message_id = latest.message_id)
  LIMIT 200
$$;
REVOKE ALL ON FUNCTION captain_unanswered_messages(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION captain_unanswered_messages(timestamptz) TO omnidesk_app;
