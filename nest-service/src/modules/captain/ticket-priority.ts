import { Injectable } from '@nestjs/common';
import { TICKET_PRIORITIES } from '../../common/values';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';
import { addActivity } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { applyTriage } from './captain-triage';

const PRIORITY_TIMEOUT_MS = 10_000;
const UNANSWERED_FOR_HIGH = 3; // the customer wrote this many times since our last reply
const WHO = 'Synexa Desk';

type Priority = (typeof TICKET_PRIORITIES)[number];

/**
 * The ticket's priority when the AI does not answer the chat (the AI is off for the inbox, a person has the chat,
 * or the gate stopped it). When the AI answers, its reply already sorts the message (applyTriage in captain-result.ts).
 *   fromWords():   asks the AI service how urgent the message is (POST /v1/priority: word rules, the LLM only for
 *                  unclear Roman Urdu / Urdu). The table of what is urgent / high / normal / low is in ai-service ticket_triage.py.
 *   fromWaiting(): the customer wrote 3 times since our last reply → at least high. Needs no AI.
 * The priority only goes up (applyTriage); "low" is only set on a new ticket.
 */
@Injectable()
export class TicketPriority {
  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  async fromWords(tenantId: string, ticketId: string, messageId: string) {
    const message = await this.db.forTenant(tenantId, (tx) => tx.messages.findUnique({ where: { id: messageId }, select: { content: true } }));
    if (!message?.content.trim()) return;

    const response = await fetch(`${env.aiServiceUrl}/v1/priority`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
      body: JSON.stringify({ text: message.content }),
      signal: AbortSignal.timeout(PRIORITY_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`AI service returned HTTP ${response.status}`);
    const { priority } = (await response.json()) as { priority?: string };
    if (!TICKET_PRIORITIES.includes(priority as Priority)) return;

    const updated = await this.db.forTenant(tenantId, (tx) => applyTriage(tx, tenantId, ticketId, { priority: priority as Priority, label: null }, WHO));
    if (updated) this.realtime.toStore(tenantId, 'ticket.updated', updated);
  }

  async fromWaiting(tenantId: string, ticketId: string) {
    const updated = await this.db.forTenant(tenantId, async (tx) => {
      const lastReply = await tx.messages.findFirst({ where: { ticket_id: ticketId, kind: 'outgoing' }, orderBy: { created_at: 'desc' }, select: { created_at: true } });
      const waiting = await tx.messages.count({
        where: { ticket_id: ticketId, kind: 'incoming', sender_type: 'contact', ...(lastReply ? { created_at: { gt: lastReply.created_at } } : {}) },
      });
      if (waiting < UNANSWERED_FOR_HIGH) return null;

      const raised = await tx.tickets.updateMany({ where: { id: ticketId, priority: { in: ['low', 'normal'] } }, data: { priority: 'high' } });
      if (raised.count === 0) return null;
      await addActivity(tx, tenantId, ticketId, `${WHO} raised the priority to high: the customer wrote ${waiting} times without an answer`);
      return tx.tickets.findUnique({ where: { id: ticketId }, include: TICKET_VIEW });
    });
    if (updated) this.realtime.toStore(tenantId, 'ticket.updated', updated);
  }
}
