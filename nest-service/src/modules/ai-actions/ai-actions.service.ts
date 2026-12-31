import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ai_action_proposals } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { ContactEmailsService } from '../contact-emails/contact-emails.service';
import { RealtimeService } from '../realtime/realtime.service';
import { mustManageOrders, money, ShopifyActionsService } from '../shopify/shopify-actions.service';
import { addActivity } from '../tickets/ticket-helpers';
import { InternalProposeActionDto } from './ai-actions.dto';

/** The person-readable line of a suggestion, for the ticket history */
export const proposalTitle = (p: Pick<ai_action_proposals, 'action' | 'order_number' | 'amount' | 'currency'>) => {
  if (p.action === 'cancel_order') return `Cancel order ${p.order_number}`;
  return p.amount ? `Refund ${money(Number(p.amount), p.currency ?? '')} on order ${p.order_number}` : `Refund the whole order ${p.order_number}`;
};

/**
 * The AI can SUGGEST cancelling or refunding an order. It never does it: a person approves with one click, and only then
 * the same Shopify code an agent uses runs (with the approver's permission check and audit line).
 */
@Injectable()
export class AiActionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly shopify: ShopifyActionsService,
    private readonly contactEmails: ContactEmailsService,
    private readonly realtime: RealtimeService,
  ) {}

  /** The AI tool: check the order belongs to this customer, then save the suggestion */
  async propose(dto: InternalProposeActionDto) {
    const ticket = await this.db.forTenant(dto.store_id, (tx) =>
      tx.tickets.findUnique({ where: { id: dto.ticket_id }, include: { inboxes: { include: { captain_assistants: true } } } }),
    );
    if (!ticket) throw new NotFoundException('Ticket not found');
    const assistant = ticket.inboxes.captain_assistants;
    const mode = assistant ? (dto.action === 'cancel_order' ? assistant.cancel_order_mode : assistant.refund_order_mode) : 'off';
    if (!assistant || mode === 'off') return { ok: false, message: 'This action is switched off. Hand the chat to a person if the customer needs it.' };
    if (!ticket.contact_id) return { ok: false, message: 'There is no customer on this chat.' };

    // Same email rule as find_order: the customer's own email, never a guess
    let email = dto.email?.trim() || '';
    const chosen = await this.contactEmails.choose(dto.store_id, ticket.contact_id, email);
    if (chosen.source === 'ask') return { ok: false, message: 'The customer has several emails. Ask which one the order was placed with first.' };
    email = chosen.email;
    if (!email) return { ok: false, message: 'Ask the customer for the email the order was placed with first.' };

    const order = await this.shopify.findOrderForAction(dto.store_id, dto.order_number, email);
    if (!order) return { ok: false, message: 'No order matches this order number and email.' };
    if (order.cancelled) return { ok: false, message: `Order ${order.order_number} is already cancelled.` };
    if (dto.action === 'cancel_order' && order.shipped) return { ok: false, message: `Order ${order.order_number} has already shipped, so it cannot be cancelled. Offer a return instead, or hand the chat to a person.` };
    if (dto.action === 'refund_order' && dto.amount !== undefined && dto.amount > order.total) return { ok: false, message: `The refund cannot be more than the order total (${money(order.total, order.currency)}).` };

    const amount = dto.action === 'refund_order' ? (dto.amount ?? null) : null;
    const created = await this.db.forTenant(dto.store_id, async (tx) => {
      const waiting = await tx.ai_action_proposals.findFirst({ where: { ticket_id: dto.ticket_id, action: dto.action, order_id: order.id, status: 'waiting' } });
      if (waiting) return { row: waiting, repeated: true };
      const row = await tx.ai_action_proposals.create({
        data: {
          tenant_id: dto.store_id,
          ticket_id: dto.ticket_id,
          assistant_id: assistant.id,
          action: dto.action,
          order_id: order.id,
          order_number: order.order_number,
          amount,
          currency: order.currency,
          reason: dto.reason.trim(),
        },
      });
      await addActivity(tx, dto.store_id, dto.ticket_id, `${assistant.name} suggests: ${proposalTitle(row)} (waiting for a person)`);
      return { row, repeated: false };
    });

    if (!created.repeated) this.realtime.toStore(dto.store_id, 'proposal.changed', { ticket_id: dto.ticket_id });
    return {
      ok: true,
      proposal_id: created.row.id,
      message: `Suggested to the team: ${proposalTitle(created.row)}. Nothing has been done yet. A person must approve it first, so tell the customer our team will review it and confirm.`,
    };
  }

  list(tenantId: string, ticketId: string) {
    return this.db.forTenant(tenantId, (tx) => tx.ai_action_proposals.findMany({ where: { ticket_id: ticketId }, orderBy: { created_at: 'desc' }, take: 20 }));
  }

  /** One click: runs the real action as the person who approved */
  async approve(store: StoreContext, userId: string, id: string) {
    mustManageOrders(store); // checked first: a plain agent clicking must not use up the suggestion
    const claimed = await this.db.forTenant(store.tenantId, async (tx) => {
      const taken = await tx.ai_action_proposals.updateMany({
        where: { id, status: 'waiting' },
        data: { status: 'approved', decided_by_member_id: store.memberId, decided_at: new Date() },
      });
      return taken.count === 1 ? tx.ai_action_proposals.findUniqueOrThrow({ where: { id } }) : null;
    });
    if (!claimed) {
      const exists = await this.db.forTenant(store.tenantId, (tx) => tx.ai_action_proposals.findUnique({ where: { id }, select: { id: true } }));
      if (!exists) throw new NotFoundException('Suggestion not found');
      throw new ConflictException('This suggestion was already decided');
    }

    try {
      const result =
        claimed.action === 'cancel_order'
          ? await this.shopify.cancel(store, userId, claimed.order_id, { ticket_id: claimed.ticket_id, reason: 'CUSTOMER' })
          : // no amount on the suggestion = refund the whole order
            await this.shopify.refund(store, userId, claimed.order_id, { ticket_id: claimed.ticket_id, ...(claimed.amount ? { amount: Number(claimed.amount) } : { whole_order: true }), reason: claimed.reason.slice(0, 300) });
      return await this.finish(store.tenantId, claimed.id, claimed.ticket_id, 'approved', result.message);
    } catch (e) {
      // It did not work (for example Shopify is not connected): back to waiting, with the reason on the card, so it can be tried again or dismissed
      const reason = (e instanceof Error ? e.message : 'The action failed').slice(0, 500);
      await this.db.forTenant(store.tenantId, (tx) => tx.ai_action_proposals.update({ where: { id: claimed.id }, data: { status: 'waiting', decided_by_member_id: null, decided_at: null, result_message: reason } }));
      this.realtime.toStore(store.tenantId, 'proposal.changed', { ticket_id: claimed.ticket_id });
      throw e;
    }
  }

  async dismiss(store: StoreContext, id: string) {
    const row = await this.db.forTenant(store.tenantId, async (tx) => {
      const taken = await tx.ai_action_proposals.updateMany({
        where: { id, status: 'waiting' },
        data: { status: 'dismissed', decided_by_member_id: store.memberId, decided_at: new Date() },
      });
      if (taken.count !== 1) return null;
      const found = await tx.ai_action_proposals.findUniqueOrThrow({ where: { id } });
      await addActivity(tx, store.tenantId, found.ticket_id, `${store.name} dismissed the AI suggestion: ${proposalTitle(found)}`);
      return found;
    });
    if (!row) throw new BadRequestException('This suggestion is not waiting any more');
    this.realtime.toStore(store.tenantId, 'proposal.changed', { ticket_id: row.ticket_id });
    return row;
  }

  private async finish(tenantId: string, id: string, ticketId: string, status: 'approved', message: string) {
    const row = await this.db.forTenant(tenantId, (tx) => tx.ai_action_proposals.update({ where: { id }, data: { status, result_message: message.slice(0, 500) } }));
    this.realtime.toStore(tenantId, 'proposal.changed', { ticket_id: ticketId });
    return row;
  }
}
