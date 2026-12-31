import { ForbiddenException, Injectable } from '@nestjs/common';
import { macros, Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { isShopifyAction, ShopifyActionsService } from '../shopify/shopify-actions.service';
import { isToolAction, OrderToolsService, ToolMacroAction } from '../shopify/order-tools.service';
import { DatabaseService } from '../../database/database.service';
import { mustSeeTicket } from '../tickets/ticket-scope';
import { TicketAction, TicketActionsService } from '../automations/ticket-actions.service';
import { CreateMacroDto, RunMacroDto, UpdateMacroDto } from './macros.dto';

/**
 * Macros: a saved list of actions an agent runs on a ticket with one click
 * (e.g. "Refund approved": add label refund + send the refund message + solve).
 * Personal macros belong to their maker; public ones are for everyone and only administrators change them.
 */
@Injectable()
export class MacrosService {
  constructor(
    private readonly db: DatabaseService,
    private readonly actions: TicketActionsService,
    private readonly shopify: ShopifyActionsService,
    private readonly orderTools: OrderToolsService,
  ) {}

  /** The public macros + my own */
  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.macros.findMany({
        where: { OR: [{ visibility: 'public' }, { owner_member_id: store.memberId }] },
        orderBy: { name: 'asc' },
      }),
    );
  }

  create(store: StoreContext, dto: CreateMacroDto) {
    const visibility = dto.visibility ?? 'personal';
    if (visibility === 'public' && store.role !== 'administrator') throw new ForbiddenException('Only administrators make public macros');
    this.shopify.checkMacroActions(store, dto.actions); // Shopify actions: only people who may change orders
    this.orderTools.checkMacroActions(store, dto.actions);
    return this.db.forTenant(store.tenantId, async (tx) => {
      await this.actions.checkActions(tx, dto.actions);
      return tx.macros.create({
        data: { tenant_id: store.tenantId, name: dto.name, visibility, owner_member_id: store.memberId, actions: dto.actions as unknown as Prisma.InputJsonArray },
      });
    });
  }

  update(store: StoreContext, id: string, dto: UpdateMacroDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      this.mustBeAllowed(store, await tx.macros.findUniqueOrThrow({ where: { id } }));
      if (dto.visibility === 'public' && store.role !== 'administrator') throw new ForbiddenException('Only administrators make public macros');
      if (dto.actions) {
        this.shopify.checkMacroActions(store, dto.actions);
        this.orderTools.checkMacroActions(store, dto.actions);
        await this.actions.checkActions(tx, dto.actions);
      }
      const { actions, ...rest } = dto;
      return tx.macros.update({ where: { id }, data: { ...rest, ...(actions ? { actions: actions as unknown as Prisma.InputJsonArray } : {}) } });
    });
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, async (tx) => {
      this.mustBeAllowed(store, await tx.macros.findUniqueOrThrow({ where: { id } }));
      await tx.macros.delete({ where: { id } });
    });
    return { ok: true };
  }

  /**
   * Runs the macro's actions on a ticket, as you (replies and notes show your name).
   * The Shopify actions go first. If Shopify says no, the macro stops: no message is sent, nothing else is changed
   * (a call to Shopify cannot be undone if the rest fails to save).
   */
  async run(store: StoreContext, userId: string, id: string, { ticket_id: ticketId, shipping_address }: RunMacroDto) {
    const macro = await this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, ticketId); // custom roles: only tickets they may work on
      return tx.macros.findUniqueOrThrow({ where: { id } });
    });
    if (macro.visibility === 'personal' && macro.owner_member_id !== store.memberId) throw new ForbiddenException('This is someone else\'s personal macro');
    const all = macro.actions as unknown as TicketAction[];
    const onOrder = (a: TicketAction) => isShopifyAction(a.type) || isToolAction(a.type);
    for (const action of all.filter(onOrder)) {
      if (isToolAction(action.type)) await this.orderTools.runMacroAction(store, userId, ticketId, { type: action.type as ToolMacroAction, value: action.value });
      else await this.shopify.runMacroAction(store, userId, ticketId, { type: action.type as Parameters<ShopifyActionsService['runMacroAction']>[3]['type'], value: action.value }, shipping_address);
      await this.shopify.settled(); // the customer's notice of this step goes out before the macro's next message
    }
    return this.actions.run(store.tenantId, ticketId, all.filter((a) => !onOrder(a)), { memberId: store.memberId, name: store.name });
  }

  // Personal: only its maker. Public: administrators.
  private mustBeAllowed(store: StoreContext, macro: macros) {
    const allowed = macro.visibility === 'personal' ? macro.owner_member_id === store.memberId : store.role === 'administrator';
    if (!allowed) throw new ForbiddenException(macro.visibility === 'personal' ? 'This is someone else\'s personal macro' : 'Only administrators change public macros');
  }
}
