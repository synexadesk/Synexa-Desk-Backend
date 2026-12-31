import { TICKET_PRIORITIES } from '../../common/values';
import { Tx } from '../../database/database.service';
import { addActivity, addTicketLabel } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { AiTriageDto } from './captain.dto';

/**
 * The AI sorted the customer's message: a label for the topic ("damaged-item") and a priority.
 * - The label is added once. If the ticket has it already, nothing happens.
 * - The priority only goes UP. A ticket that is already high or urgent (maybe set by a person) is never lowered.
 *   The check is part of the update, so a person who changes the priority at the same moment is never overwritten by an older reading.
 * - "low" is the one exception: a NEW ticket (this is the customer's first message) that is only a greeting or a thank-you
 *   goes from normal to low. The next real question raises it again.
 * Returns the ticket as the screens show it when something changed (so they can refresh), or null when nothing changed.
 */
export async function applyTriage(tx: Tx, tenantId: string, ticketId: string, triage: AiTriageDto, who: string) {
  const changes: string[] = [];

  if (triage.label) {
    const has = await tx.ticket_labels.findFirst({ where: { ticket_id: ticketId, labels: { title: triage.label } }, select: { label_id: true } });
    if (!has) {
      await addTicketLabel(tx, tenantId, ticketId, triage.label);
      changes.push(`added the label "${triage.label}"`);
    }
  }

  const rank = TICKET_PRIORITIES.indexOf(triage.priority);
  if (rank > 0) {
    const lower = TICKET_PRIORITIES.slice(0, rank);
    const raised = await tx.tickets.updateMany({ where: { id: ticketId, priority: { in: [...lower] } }, data: { priority: triage.priority } });
    if (raised.count > 0) changes.push(`raised the priority to ${triage.priority}`);
  } else if (rank === 0 && (await tx.messages.count({ where: { ticket_id: ticketId, kind: 'incoming', sender_type: 'contact' } })) === 1) {
    const lowered = await tx.tickets.updateMany({ where: { id: ticketId, priority: 'normal' }, data: { priority: 'low' } });
    if (lowered.count > 0) changes.push('set the priority to low');
  }

  if (changes.length === 0) return null;
  await addActivity(tx, tenantId, ticketId, `${who} ${changes.join(' and ')}`);
  return tx.tickets.findUnique({ where: { id: ticketId }, include: TICKET_VIEW });
}
