import { Injectable, Logger } from '@nestjs/common';
import { captain_assistants, Prisma, tickets } from '@prisma/client';
import { TicketEvents } from '../../common/ticket-events';
import { DatabaseService } from '../../database/database.service';
import { InboundService } from '../channels/inbound.service';
import { OutboundService, toVisitorMessage } from '../channels/outbound.service';
import { CsatService } from '../csat/csat.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { addActivity, addTicketLabel, removeTicketLabel, statusDates } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { applyTriage } from './captain-triage';
import { STRIKE_WINDOW_MS, Strike } from './captain-context';
import { AiActionDto, AiReplyResponseDto } from './captain.dto';

/** v2: the only ticket facts the AI service may write, and the only labels and flags it may set */
const FACT_KEYS = new Set(['order_number', 'order_email', 'awaiting', 'awaiting_intent', 'awaiting_action', 'unclear_count', 'failed_lookups', 'offer_made']);
const AI_LABELS = new Set(['suspicious', 'spam']);
const AI_FLAGS = new Set(['ai_blocked', 'ai_muted']);
const MAX_STRIKES_KEPT = 20;

/** Sent to the customer when the AI gives the chat to a person and the assistant has no hand-off message of its own */
const DEFAULT_HANDOFF_MESSAGE = "I'm connecting you with a human teammate who can help further.";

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
    await this.applyTriage(ctx); // the label and the priority, whatever the AI did with the reply (also when it hands the chat to a person)
    if (ctx.result.pipeline === 'v2') await this.applyActions(ctx);
    switch (ctx.result.outcome) {
      case 'muted':
        return this.handleMuted(ctx);
      case 'replied':
        return this.handleReplied(ctx);
      case 'drafted':
        return this.handleDrafted(ctx);
      case 'handed_off':
        return this.handleHandedOff(ctx);
      case 'resolved':
        return this.handleResolved(ctx);
      case 'error':
        return this.aiFailed(ctx.tenantId, ctx.ticket, ctx.assistant, ctx.result.error || 'The AI failed.', ctx.result.text);
    }
  }

  /**
   * v2: the side effects the AI service asks for, checked here before they are written: strikes on the customer,
   * flags and facts on the ticket, the two AI labels, notes and activity lines. A problem here never stops the reply.
   */
  private async applyActions({ tenantId, ticket, result }: OutcomeContext): Promise<void> {
    const actions = (result.actions ?? []) as AiActionDto[];
    if (!actions.length) return;
    try {
      const notes = await this.db.forTenant(tenantId, async (tx) => {
        const current = await tx.tickets.findUnique({ where: { id: ticket.id }, select: { custom_attributes: true, order_number: true, contact_id: true } });
        if (!current) return [];
        const attrs = { ...((current.custom_attributes ?? {}) as Record<string, unknown>) };
        const facts = { ...((attrs.ticket_facts as Record<string, unknown>) ?? {}) };
        const strikes: Strike[] = [];
        const created = [];
        for (const a of actions) {
          if (a.type === 'ticket_facts' && a.data && typeof a.data === 'object') {
            for (const [key, value] of Object.entries(a.data)) {
              if (!FACT_KEYS.has(key)) continue;
              if (value === null || value === undefined) delete facts[key];
              else facts[key] = typeof value === 'string' ? value.slice(0, 200) : value;
            }
          } else if (a.type === 'flag' && a.name && AI_FLAGS.has(a.name)) {
            attrs[a.name] = String(a.value ?? 'yes').slice(0, 40);
          } else if (a.type === 'label' && a.label && AI_LABELS.has(a.label)) {
            await addTicketLabel(tx, tenantId, ticket.id, a.label);
          } else if (a.type === 'activity' && a.text) {
            await addActivity(tx, tenantId, ticket.id, a.text.slice(0, 300));
          } else if (a.type === 'note' && a.text) {
            created.push(
              await tx.messages.create({
                data: { tenant_id: tenantId, ticket_id: ticket.id, kind: 'activity', sender_type: 'system', sender_name: 'System', content: a.text.slice(0, 500), content_attributes: { type: 'ai_note' } },
              }),
            );
          } else if (a.type === 'strike' && a.reason && ['injection', 'spam', 'off_topic'].includes(a.reason)) {
            strikes.push({ reason: a.reason, at: new Date().toISOString() });
          }
        }
        attrs.ticket_facts = facts;
        const orderNumber = typeof facts.order_number === 'string' && !current.order_number ? facts.order_number.slice(0, 64) : undefined;
        await tx.tickets.update({ where: { id: ticket.id }, data: { custom_attributes: attrs as Prisma.InputJsonValue, ...(orderNumber ? { order_number: orderNumber } : {}) } });
        if (strikes.length && current.contact_id) {
          const contact = await tx.contacts.findUnique({ where: { id: current.contact_id }, select: { custom_attributes: true } });
          const cattrs = { ...((contact?.custom_attributes ?? {}) as Record<string, unknown>) };
          const now = Date.now();
          const kept = (Array.isArray(cattrs.ai_strikes) ? (cattrs.ai_strikes as Strike[]) : []).filter((s) => s && now - Date.parse(s.at) < STRIKE_WINDOW_MS);
          cattrs.ai_strikes = [...kept, ...strikes].slice(-MAX_STRIKES_KEPT);
          await tx.contacts.update({ where: { id: current.contact_id }, data: { custom_attributes: cattrs as Prisma.InputJsonValue } });
        }
        return created;
      });
      for (const note of notes) this.realtime.messageCreated(tenantId, note);
    } catch (e) {
      this.log.warn(`AI actions for ticket ${ticket.id}: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** v2: three junk strikes in 24 hours. The AI stops on this chat; nobody is assigned or notified. Giving the chat back to the AI turns it on again. */
  private async handleMuted({ tenantId, ticket }: OutcomeContext): Promise<void> {
    const updated = await this.db.forTenant(tenantId, async (tx) => {
      const saved = await tx.tickets.update({ where: { id: ticket.id }, data: { assigned_to_ai: false }, include: TICKET_VIEW });
      await addActivity(tx, tenantId, ticket.id, 'The AI stopped answering this chat (3 junk messages in 24 hours). Give the chat back to the AI to turn it on again.');
      return saved;
    });
    this.realtime.toStore(tenantId, 'ticket.updated', updated);
  }

  /** The AI's label (topic) and priority for the ticket. A problem here must never stop the reply itself. */
  private async applyTriage({ tenantId, ticket, assistant, result }: OutcomeContext): Promise<void> {
    if (!result.triage) return;
    try {
      const updated = await this.db.forTenant(tenantId, (tx) => applyTriage(tx, tenantId, ticket.id, result.triage!, assistant.name));
      if (updated) this.realtime.toStore(tenantId, 'ticket.updated', updated);
    } catch (e) {
      this.log.warn(`Label / priority for ticket ${ticket.id}: ${e instanceof Error ? e.message : e}`);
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

  /**
   * The AI could not finish: a step took too long or failed, or the AI service did not answer.
   * A person takes the chat at once, also when replies are not reviewed. The customer gets the hand-off message
   * (only when the AI had the chat), and the team sees a note with the reason and a Retry button.
   */
  async aiFailed(tenantId: string, ticket: tickets, assistant: captain_assistants | null, reason: string, text = ''): Promise<void> {
    if (ticket.assigned_to_ai && assistant) await this.sendHandoffMessage(tenantId, ticket, assistant, text);
    await this.giveTicketToAgents(tenantId, ticket.id, 'AI error');
    const note = await this.db.forTenant(tenantId, (tx) =>
      tx.messages.create({
        data: {
          tenant_id: tenantId,
          ticket_id: ticket.id,
          kind: 'activity',
          sender_type: 'system',
          sender_name: 'System',
          content: `The AI could not reply, so a person has this chat now. Why: ${reason}`,
          content_attributes: { type: 'ai_failed' },
        },
      }),
    );
    this.realtime.messageCreated(tenantId, note);
  }

  /** Retry worked: the chat goes back to the AI, as it was before the AI failed */
  async giveTicketBackToAi(tenantId: string, ticketId: string): Promise<void> {
    const updated = await this.db.forTenant(tenantId, async (tx) => {
      await removeTicketLabel(tx, ticketId, 'escalated');
      await addActivity(tx, tenantId, ticketId, 'Retry worked: the AI answers this chat again');
      return tx.tickets.update({ where: { id: ticketId }, data: { assigned_to_ai: true, assignee_member_id: null }, include: TICKET_VIEW });
    });
    this.realtime.toStore(tenantId, 'ticket.updated', updated);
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
    // v2 "review_on:needs_team:payment_file,...": after a person sends this draft, the chat goes to them (messages.service sendDraft)
    const needsTeam = result.pipeline === 'v2' && result.reason?.startsWith('review_on:needs_team:') ? result.reason.split(':')[2].split(',').filter(Boolean) : [];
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
          ...(needsTeam.length ? { content_attributes: { needs_team: needsTeam } } : {}),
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
    // v2 "needs_team": the AI's reply goes out as it is, then the team takes the chat
    if (result.pipeline === 'v2' && result.reason?.startsWith('needs_team') && result.text.trim()) {
      await this.sendAiText(tenantId, ticket, assistant, result.text);
      await this.giveTicketToAgents(tenantId, ticket.id, result.reason.slice(0, 80));
      return;
    }
    await this.sendHandoffMessage(tenantId, ticket, assistant, result.text);
    await this.giveTicketToAgents(tenantId, ticket.id, (result.pipeline === 'v2' && result.reason) || result.intent || 'handoff');
  }

  /** v2: one message from the assistant to the customer, exactly as written */
  private async sendAiText(tenantId: string, ticket: tickets, assistant: captain_assistants, text: string): Promise<void> {
    if (!ticket.contact_id) return;
    const message = await this.db.forTenant(tenantId, (tx) =>
      tx.messages.create({
        data: { tenant_id: tenantId, ticket_id: ticket.id, kind: 'outgoing', sender_type: 'assistant', sender_assistant_id: assistant.id, sender_name: assistant.name, content: text.trim(), delivery_status: 'sending' },
      }),
    );
    this.realtime.messageCreated(tenantId, message);
    await this.outbound.deliver(tenantId, message.id);
  }

  /** "A person will help you": the assistant's own hand-off message, else the AI's text, else the default */
  private async sendHandoffMessage(tenantId: string, ticket: tickets, assistant: captain_assistants, text: string): Promise<void> {
    const handoffText = assistant.handoff_message.trim() || text.trim() || DEFAULT_HANDOFF_MESSAGE;
    if (ticket.contact_id) {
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
