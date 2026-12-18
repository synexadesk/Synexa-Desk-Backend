import { Tx } from '../../database/database.service';

/**
 * "Whose turn is it?" — the colour of a conversation card.
 *   needs_reply  RED    given to the team (assigned, or escalated) and no person has answered the customer's last message
 *   awaiting     AMBER  the last public message is ours: we wait for the customer
 *   resolved     TEAL   solved or closed
 *   ai_pending   WHITE  the customer wrote and the AI has not answered yet
 *   null                spam / non-support-related (they are not counted), or nothing was said yet
 * Private notes, activity lines and the CSAT survey are not public messages.
 */
export type ReplyState = 'needs_reply' | 'awaiting' | 'resolved' | 'ai_pending';

export async function replyStates(tx: Tx, ticketIds: string[]) {
  const states = new Map<string, ReplyState | null>();
  if (!ticketIds.length) return states;

  // "Team-owned" = assigned to a person or escalated. A team-owned ticket waits for a PERSON: a message from
  // the AI or the system (for example "Our team will take it from here") does not answer the customer.
  const rows = await tx.$queryRaw<{ id: string; state: ReplyState | null }[]>`
    SELECT b.id,
      CASE
        WHEN b.hidden THEN NULL
        WHEN b.status IN ('solved', 'closed') THEN 'resolved'
        WHEN b.owned AND b.last_in IS NOT NULL AND (b.last_human IS NULL OR b.last_human < b.last_in) THEN 'needs_reply'
        WHEN b.last_kind = 'outgoing' THEN 'awaiting'
        WHEN b.last_kind = 'incoming' THEN 'ai_pending'
      END AS state
    FROM (
      SELECT t.id, t.status,
        EXISTS (SELECT 1 FROM ticket_labels tl JOIN labels l ON l.id = tl.label_id
                WHERE tl.ticket_id = t.id AND l.title IN ('spam', 'non-support-related')) AS hidden,
        (t.assignee_member_id IS NOT NULL OR EXISTS (SELECT 1 FROM ticket_labels tl JOIN labels l ON l.id = tl.label_id
                WHERE tl.ticket_id = t.id AND l.title = 'escalated')) AS owned,
        last.kind AS last_kind, last.last_in, last.last_human
      FROM tickets t
      LEFT JOIN LATERAL (
        SELECT (array_agg(m.kind ORDER BY m.created_at DESC))[1] AS kind,
               max(m.created_at) FILTER (WHERE m.kind = 'incoming') AS last_in,
               max(m.created_at) FILTER (WHERE m.kind = 'outgoing' AND m.sender_type = 'member') AS last_human
        FROM messages m
        WHERE m.ticket_id = t.id AND m.kind IN ('incoming', 'outgoing')
          AND coalesce(m.content_attributes->>'type', '') <> 'csat_survey'
      ) last ON true
      WHERE t.id = ANY(${ticketIds}::uuid[])
    ) b`;
  for (const row of rows) states.set(row.id, row.state);
  return states;
}

/** The three counters above the list: open tickets that need a reply, open tickets we wait on, solved today */
export function countStates(states: Iterable<ReplyState | null>) {
  const counters = { needs_reply: 0, awaiting: 0, resolved_today: 0 };
  for (const state of states) {
    if (state === 'needs_reply') counters.needs_reply++;
    else if (state === 'awaiting') counters.awaiting++;
    else if (state === 'resolved') counters.resolved_today++;
  }
  return counters;
}
