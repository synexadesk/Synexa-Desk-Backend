import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { tooMany } from '../../common/rate-limit';
import { hmac, sameSignature } from '../../common/security';
import { UUID_PATTERN } from '../../common/values';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { OutboundService } from '../channels/outbound.service';
import { RealtimeService } from '../realtime/realtime.service';
import { addActivity, addSystemReply, addTicketLabel } from '../tickets/ticket-helpers';
import { surveyEmailHtml, surveyText } from './csat-email';
import { RateDto } from './csat.dto';

/**
 * CSAT ("how happy were you?"), turned on per inbox (Settings → Inboxes → CSAT).
 * When a ticket is solved the customer gets a link: APP_URL/survey/<token>.
 * The token = store id + ticket id + a signature, so nobody can make a link for another ticket.
 */
@Injectable()
export class CsatService {
  constructor(
    private readonly db: DatabaseService,
    private readonly outbound: OutboundService,
    private readonly realtime: RealtimeService,
  ) {}

  /**
   * After "solved": send the survey once per ticket (if the inbox asks for CSAT). An agent's "Send CSAT" button
   * (manual) sends it even when the inbox has CSAT turned off. It goes out through the ticket's own channel:
   * an email gets five clickable stars, other channels the stars and the link.
   */
  async sendSurvey(tenantId: string, ticketId: string, manual = false) {
    const message = await this.db.forTenant(tenantId, async (tx) => {
      const ticket = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId }, include: { inboxes: true } });
      if ((!manual && !ticket.inboxes.csat_enabled) || !ticket.contact_id) return null;

      const alreadySent = await tx.messages.count({ where: { ticket_id: ticketId, content_attributes: { path: ['type'], equals: 'csat_survey' } } });
      if (alreadySent) return null;

      const intro = ticket.inboxes.csat_message || 'How did we do? Please rate the help you got from us:';
      const link = this.surveyLink(tenantId, ticketId);
      const attributes = { type: 'csat_survey', ...(ticket.inboxes.channel_type === 'email' ? { html: surveyEmailHtml(intro, link) } : {}) };
      const survey = await addSystemReply(tx, tenantId, ticketId, surveyText(intro, link), attributes);
      await addTicketLabel(tx, tenantId, ticketId, 'csat-sent');
      return survey;
    });
    if (!message) return null;

    this.realtime.messageCreated(tenantId, message);
    return this.outbound.deliver(tenantId, message.id);
  }

  surveyLink(tenantId: string, ticketId: string) {
    return `${env.appUrl}/survey/${tenantId}.${ticketId}.${this.sign(tenantId, ticketId)}`;
  }

  // ---------- The public survey page ----------

  /** GET /csat/:token → what the survey page shows (and the earlier answer, if any) */
  async survey(token: string) {
    const { tenantId, ticketId } = this.readToken(token);
    return this.db.forTenant(tenantId, async (tx) => {
      const ticket = await tx.tickets.findUniqueOrThrow({
        where: { id: ticketId },
        select: {
          number: true,
          tenants: { select: { name: true } },
          inboxes: { select: { csat_display_type: true, csat_message: true } },
          csat_responses: { select: { rating: true, comment: true } },
        },
      });
      return {
        store_name: ticket.tenants.name,
        ticket_number: ticket.number,
        display_type: ticket.inboxes.csat_display_type, // "emoji" or "star"
        message: ticket.inboxes.csat_message,
        rating: ticket.csat_responses?.rating ?? null,
        comment: ticket.csat_responses?.comment ?? null,
      };
    });
  }

  /** POST /csat/:token { rating, comment } — answering again changes the answer */
  async rate(token: string, dto: RateDto) {
    const { tenantId, ticketId } = this.readToken(token);
    if (tooMany(`csat:${ticketId}`, 10, 60)) throw new HttpException('Too many tries. Wait a minute.', HttpStatus.TOO_MANY_REQUESTS);

    const activity = await this.db.forTenant(tenantId, async (tx) => {
      const ticket = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId } });
      const answer = { rating: dto.rating, comment: dto.comment?.trim() || null };
      await tx.csat_responses.upsert({
        where: { ticket_id: ticketId },
        create: { tenant_id: tenantId, ticket_id: ticketId, contact_id: ticket.contact_id, member_id: ticket.assignee_member_id, ...answer },
        update: answer,
      });
      return addActivity(tx, tenantId, ticketId, `The customer rated this ticket ${dto.rating}/5${answer.comment ? `: "${answer.comment}"` : ''}`);
    });
    this.realtime.messageCreated(tenantId, activity);
    return { ok: true };
  }

  // ---------- helpers ----------

  private sign(tenantId: string, ticketId: string) {
    return hmac('sha256', env.jwtSecret, `csat:${tenantId}.${ticketId}`, 'hex').slice(0, 32);
  }

  private readToken(token: string) {
    const [tenantId, ticketId, signature] = token.split('.');
    const valid = UUID_PATTERN.test(tenantId ?? '') && UUID_PATTERN.test(ticketId ?? '') && sameSignature(signature, this.sign(tenantId, ticketId));
    if (!valid) throw new NotFoundException('This survey link is not valid');
    return { tenantId, ticketId };
  }
}
