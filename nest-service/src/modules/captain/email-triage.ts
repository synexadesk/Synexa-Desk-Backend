import { Injectable, Logger } from '@nestjs/common';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { addActivity, addTicketLabel, statusDates } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';

export const TRIAGE_MIN_CONFIDENCE = 0.8;
const TRIAGE_TIMEOUT_MS = 20_000;

// The AI's category → the label on the ticket
const LABEL_FOR: Record<string, string> = { spam: 'spam', non_support: 'non-support-related' };

/**
 * Email triage (Settings → Inboxes → Email → "Triage"). The AI reads each NEW email and says if it is
 * a customer request, spam, or not support related. Only when it is sure (80% or more) the ticket gets a label
 * and a note, and Captain does not answer it. In "close" mode the ticket is also closed.
 * Any doubt or error means "normal support mail": a real customer is never hidden by mistake.
 */
@Injectable()
export class EmailTriage {
  private readonly log = new Logger('EmailTriage');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly sla: SlaClockService,
  ) {}

  /** Returns true when the mail was sorted out as spam / not support (so the AI must stay quiet) */
  async check(tenantId: string, ticketId: string, messageId: string): Promise<boolean> {
    const mail = await this.loadMail(tenantId, ticketId, messageId);
    if (!mail) return false;

    const verdict = await this.ask(mail).catch((e) => {
      this.log.warn(`Triage of ticket ${ticketId}: ${e instanceof Error ? e.message : e}`);
      return null;
    });
    const label = verdict ? LABEL_FOR[verdict.category] : undefined;
    if (!verdict || !label || verdict.confidence < TRIAGE_MIN_CONFIDENCE) return false;

    const percent = Math.round(verdict.confidence * 100);
    const updated = await this.db.forTenant(tenantId, async (tx) => {
      await addTicketLabel(tx, tenantId, ticketId, label);
      await tx.tickets.updateMany({ where: { id: ticketId, priority: 'normal' }, data: { priority: 'low' } }); // nobody is waiting for an answer
      await addActivity(tx, tenantId, ticketId, `AI triage: this email looks like "${label}" (${percent}% sure). Captain did not answer it.`);
      if (mail.mode === 'close') {
        await tx.tickets.update({ where: { id: ticketId }, data: { status: 'closed', assigned_to_ai: false, ...statusDates('closed') } });
        await addActivity(tx, tenantId, ticketId, 'Closed automatically by AI triage');
        await this.sla.onSolved(tx, ticketId);
      }
      return tx.tickets.findUniqueOrThrow({ where: { id: ticketId }, include: TICKET_VIEW });
    });
    this.realtime.toStore(tenantId, 'ticket.updated', updated);
    return true;
  }

  // The first customer mail of an email ticket in an inbox that has triage on (else null)
  private loadMail(tenantId: string, ticketId: string, messageId: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      const ticket = await tx.tickets.findUnique({ where: { id: ticketId }, include: { inboxes: true, contacts: true } });
      const mode = ticket?.inboxes.email_triage_mode;
      if (!ticket || ticket.inboxes.channel_type !== 'email' || !mode || mode === 'off') return null;

      const message = await tx.messages.findUnique({ where: { id: messageId } });
      if (!message || message.kind !== 'incoming') return null;
      const customerMails = await tx.messages.count({ where: { ticket_id: ticketId, kind: 'incoming' } });
      if (customerMails !== 1) return null; // only new tickets

      return { mode, subject: ticket.subject, text: message.content, from: ticket.contacts?.email ?? '' };
    });
  }

  private async ask(mail: { subject: string; text: string; from: string }) {
    const response = await fetch(`${env.aiServiceUrl}/v1/triage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
      body: JSON.stringify({ subject: mail.subject, text: mail.text, from_email: mail.from }),
      signal: AbortSignal.timeout(TRIAGE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`AI service returned HTTP ${response.status}`);
    return (await response.json()) as { category: string; confidence: number };
  }
}
