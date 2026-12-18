import { Injectable, Logger } from '@nestjs/common';
import { captain_assistants, tickets } from '@prisma/client';
import { TicketEvents } from '../../common/ticket-events';
import { DatabaseService } from '../../database/database.service';
import { InboundService } from '../channels/inbound.service';
import { OutboundService, toVisitorMessage } from '../channels/outbound.service';
import { CsatService } from '../csat/csat.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { addActivity, addTicketLabel, statusDates } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { AiReplyResponseDto } from './captain.dto';

export interface OutcomeContext {
  tenantId: string;
  ticket: tickets;
  assistant: captain_assistants;
  result: AiReplyResponseDto;
}

@Injectable()
export class CaptainResultHandler {
  private readonly log = new Logger('CaptainResult');

  constructor(
    private readonly db: DatabaseService,
    private readonly outbound: OutboundService,
    private readonly inbound: InboundService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly sla: SlaClockService,
    private readonly csat: CsatService,
    private readonly events: TicketEvents,
  ) {}

  async apply(ctx: OutcomeContext): Promise<void> {
    switch (ctx.result.outcome) {
      case 'replied':
        return this.handleReplied(ctx);
      case 'drafted':
        return this.handleDrafted(ctx);
      case 'handed_off':
        return this.handleHandedOff(ctx);
      case 'resolved':
        return this.handleResolved(ctx);
      case 'error':
        return this.giveTicketToAgents(ctx.tenantId, ctx.ticket.id, ctx.result.error || 'ai_error');
    }
  }

  /**
   * Falls back to normal human flow: takes ticket off AI, assigns an agent (if none yet),
   * notifies the picked agent, and broadcasts ticket.updated.
   */
  async giveTicketToAgents(tenantId: string, ticketId: string, reason: string): Promise<void> {
    const { updated, agent, alreadyOwned } = await this.db.forTenant(tenantId, async (tx) => {
      const current = await tx.tickets.findUnique({ where: { id: ticketId }, include: TICKET_VIEW });
      if (!current) return { updated: null, agent: null, alreadyOwned: true };
      await addTicketLabel(tx, tenantId, ticketId, 'escalated');

      if (current.assignee_member_id) {
        if (!current.assigned_to_ai) return { updated: current, agent: null, alreadyOwned: true };
        const fixed = await tx.tickets.update({ where: { id: ticketId }, data: { assigned_to_ai: false }, include: TICKET_VIEW });
        return { updated: fixed, agent: null, alreadyOwned: true };
      }

      const picked = await this.inbound.pickAgent(tx, current.inbox_id);
      const saved = await tx.tickets.update({
        where: { id: ticketId },
        data: { assigned_to_ai: false, assignee_member_id: picked?.id ?? null },
        include: TICKET_VIEW,
      });
      const who = picked ? `to ${picked.users.name}` : 'to agents';
      await addActivity(tx, tenantId, ticketId, `Captain handed ticket ${who} (${reason})`);
      return { updated: saved, agent: picked, alreadyOwned: false };
    });

    if (!updated) return;
    this.realtime.toStore(tenantId, 'ticket.updated', updated);
    if (!alreadyOwned && agent) {
      await this.notifications.notify({
        tenantId,
        recipientMemberId: agent.id,
        type: 'assigned',
        ticket: { id: updated.id, number: updated.number },
        actor: { name: 'Captain' },
        body: `Assigned ticket #${updated.number} to you (${reason})`,
      });
    }
  }

  private async handleReplied({ tenantId, ticket, assistant, result }: OutcomeContext): Promise<void> {
    if (!result.text.trim()) return;
    const message = await this.db.forTenant(tenantId, async (tx) => {
      const created = await tx.messages.create({
        data: {
          tenant_id: tenantId,
          ticket_id: ticket.id,
          kind: 'outgoing',
          sender_type: 'assistant',
          sender_assistant_id: assistant.id,
          sender_name: assistant.name,
          content: result.text,
          delivery_status: 'sending',
        },
      });
      if (ticket.status === 'new') {
        await tx.tickets.update({ where: { id: ticket.id }, data: { status: 'open' } });
      }
      await this.sla.onAgentReply(tx, ticket.id);
      await addTicketLabel(tx, tenantId, ticket.id, 'ai-reply');
      return created;
    });

    this.realtime.toVisitorOfTicket(ticket.id, 'message.created', toVisitorMessage(message)); // a website visitor gets it at once
    this.realtime.messageCreated(tenantId, message);
    await this.outbound.deliver(tenantId, message.id);
  }

  private async handleDrafted({ tenantId, ticket, assistant, result }: OutcomeContext): Promise<void> {
    if (!result.text.trim()) return;
    const message = await this.db.forTenant(tenantId, async (tx) => {
      await tx.ai_drafts.updateMany({
        where: { ticket_id: ticket.id, status: 'waiting' },
        data: { status: 'replaced' },
      });
      const created = await tx.messages.create({
        data: {
          tenant_id: tenantId,
          ticket_id: ticket.id,
          kind: 'ai_draft',
          sender_type: 'assistant',
          sender_assistant_id: assistant.id,
          sender_name: assistant.name,
          content: result.text,
        },
      });
      await tx.ai_drafts.create({
        data: {
          message_id: created.id,
          tenant_id: tenantId,
          ticket_id: ticket.id,
          assistant_id: assistant.id,
          status: 'waiting',
          reviewer_member_id: assistant.reviewer_member_id,
          review_by_anyone: assistant.review_by_anyone,
        },
      });
      await addTicketLabel(tx, tenantId, ticket.id, 'ai-review');
      return created;
    });

    this.realtime.messageCreated(tenantId, message);
    if (assistant.reviewer_member_id) {
      await this.notifications.notify({
        tenantId,
        recipientMemberId: assistant.reviewer_member_id,
        type: 'ai_draft',
        ticket: { id: ticket.id, number: ticket.number },
        actor: { name: assistant.name },
        body: `New AI draft waiting on ticket #${ticket.number}`,
      });
    }
  }

  private async handleHandedOff({ tenantId, ticket, assistant, result }: OutcomeContext): Promise<void> {
    const handoffText = assistant.handoff_message.trim() || result.text.trim();
    if (handoffText && ticket.contact_id) {
      const message = await this.db.forTenant(tenantId, (tx) =>
        tx.messages.create({
          data: {
            tenant_id: tenantId,
            ticket_id: ticket.id,
            kind: 'outgoing',
            sender_type: 'assistant',
            sender_assistant_id: assistant.id,
            sender_name: assistant.name,
            content: handoffText,
            delivery_status: 'sending',
          },
        }),
      );
      this.realtime.messageCreated(tenantId, message);
      await this.outbound.deliver(tenantId, message.id);
    }

    await this.giveTicketToAgents(tenantId, ticket.id, result.intent || 'handoff');
  }

  private async handleResolved({ tenantId, ticket, assistant, result }: OutcomeContext): Promise<void> {
    const resolutionText = assistant.send_resolution_message
      ? assistant.resolution_message.trim() || result.text.trim()
      : '';

    const { message, updated } = await this.db.forTenant(tenantId, async (tx) => {
      const msg =
        resolutionText && ticket.contact_id
          ? await tx.messages.create({
              data: {
                tenant_id: tenantId,
                ticket_id: ticket.id,
                kind: 'outgoing',
                sender_type: 'assistant',
                sender_assistant_id: assistant.id,
                sender_name: assistant.name,
                content: resolutionText,
                delivery_status: 'sending',
              },
            })
          : null;
      const updated = await tx.tickets.update({
        where: { id: ticket.id },
        data: { status: 'solved', assigned_to_ai: false, ...statusDates('solved') },
        include: TICKET_VIEW,
      });
      await this.sla.onSolved(tx, ticket.id);
      await addActivity(tx, tenantId, ticket.id, `${assistant.name} marked this ticket as solved`);
      await addTicketLabel(tx, tenantId, ticket.id, 'resolved');
      return { message: msg, updated };
    });

    if (message) {
      this.realtime.messageCreated(tenantId, message);
      await this.outbound.deliver(tenantId, message.id);
    }
    this.realtime.toStore(tenantId, 'ticket.updated', updated);
    await this.events.emit('ticket_solved', { tenantId, ticketId: ticket.id });
    await this.csat.sendSurvey(tenantId, ticket.id).catch((e) => this.log.warn(`CSAT for ${ticket.id}: ${e}`));
  }
}
