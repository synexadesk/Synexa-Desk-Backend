import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { ContactEmailsService } from '../contact-emails/contact-emails.service';
import { clean, gid, money, mustManageOrders, OrderActionResult, ShopifyActionsService } from './shopify-actions.service';
import { DiscountDto, EditItemsDto, HOLD_REASONS, HoldOrderDto, MAX_DISCOUNT_PERCENT, OrderContactDto, OrderNoteTagsDto, RETURN_REASONS, ReleaseHoldDto, ReturnOrderDto, StoreCreditDto } from './shopify.dto';
import { shopifyGraphql, throwUserErrors } from './shopify-client';
import * as Q from './shopify-queries';

/** The macro actions that run these tools on the customer's last order */
export const TOOL_MACRO_ACTIONS = [
  'shopify_note_last_order', // value: the note
  'shopify_tag_last_order', // value: tags, comma separated
  'shopify_hold_last_order', // {"reason":"INCORRECT_ADDRESS"}
  'shopify_release_last_order',
  'shopify_return_last_order', // {"reason":"SIZE_TOO_SMALL"}: everything that shipped
  'shopify_discount_last_order', // {"percent":10,"days":14}
  'shopify_credit_last_order', // {"amount":500}
] as const;
export type ToolMacroAction = (typeof TOOL_MACRO_ACTIONS)[number];
export const isToolAction = (type: string): type is ToolMacroAction => (TOOL_MACRO_ACTIONS as readonly string[]).includes(type);

/** What "Edit items" shows before it changes anything */
export interface EditPreview {
  currency: string;
  old_total: number;
  new_total: number;
  difference: number; // + the customer owes more, − money goes back
  items: { title: string; quantity: number }[]; // the order as it would be
}

const HOLD_TEXT: Record<(typeof HOLD_REASONS)[number], string> = {
  INCORRECT_ADDRESS: 'while we check the delivery address with you',
  AWAITING_PAYMENT: 'until the payment arrives',
  AWAITING_RETURN_ITEMS: 'until we receive the items you are returning',
  INVENTORY_OUT_OF_STOCK: 'because an item is out of stock for a moment',
  UNKNOWN_DELIVERY_DATE: 'until we know the delivery date',
  OTHER: 'for a short while',
};
const OUR_HOLD = 'omnidesk'; // our holds carry this handle, so "release" never lifts another app's hold (for example a fraud check)

const words = (list: string[]) => list.join(', ');
const splitTags = (text: string) => text.split(',').map((t) => t.trim()).filter(Boolean);
const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const dayText = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * More things an agent does to a Shopify order from the ticket: a note / tags, hold shipping, fix the customer's email / phone,
 * edit the items, start a return or exchange, give a discount code or store credit.
 * The same steps as the first actions (ShopifyActionsService): permission → read the order live → do it in Shopify → ticket note,
 * audit log and (usually) a short message to the customer. If Shopify does not say "ok", nothing is written.
 */
@Injectable()
export class OrderToolsService {
  constructor(
    private readonly actions: ShopifyActionsService,
    private readonly db: DatabaseService,
    private readonly emails: ContactEmailsService,
  ) {}

  // ---------------------------------------------------------------- note and tags

  async noteAndTags(store: StoreContext, userId: string, orderId: string, dto: OrderNoteTagsDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const add = [...new Set((dto.add_tags ?? []).map((t) => t.trim()).filter(Boolean))];
    const remove = (dto.remove_tags ?? []).map((t) => t.trim()).filter(Boolean);
    const note = dto.note?.trim();
    if (!note && !add.length && !remove.length) throw new BadRequestException('Write a note or pick a tag');

    const connection = await this.actions.connection(store.tenantId, ['write_orders']);
    const order = await this.actions.liveOrder(connection, orderId);

    const current = order.raw.tags;
    const kept = current.filter((tag) => !remove.some((r) => sameTag(r, tag)));
    const next = [...kept, ...add.filter((tag) => !kept.some((k) => sameTag(k, tag)))];
    const tagsChanged = next.length !== current.length || next.some((tag, i) => tag !== current[i]);
    if (next.length > 250) throw new BadRequestException('An order can have up to 250 tags');
    if (!note && !tagsChanged) return { ok: true, message: `Order ${order.order_number} already has these tags.` };

    const input: Record<string, unknown> = { id: gid('Order', order.id) };
    if (tagsChanged) input.tags = next;
    if (note) input.note = [order.raw.note, `${note} (${store.name})`].filter(Boolean).join('\n').slice(0, 5000); // under the old note
    await this.actions.once(store, order, async () => throwUserErrors((await shopifyGraphql(connection, Q.UPDATE_ORDER, { input })).orderUpdate.userErrors));

    const did = [note ? 'added a note' : '', add.length ? `added the tags ${words(add)}` : '', remove.length && tagsChanged ? `removed the tags ${words(remove)}` : ''].filter(Boolean).join(' and ');
    await this.actions.record(store, userId, order, 'order.note', dto.ticket_id, `${did} on order ${order.order_number}${note ? `: "${note}"` : ''}`);
    return { ok: true, message: `Order ${order.order_number}: ${did}.` };
  }

  // ---------------------------------------------------------------- hold shipping

  async hold(store: StoreContext, userId: string, orderId: string, dto: HoldOrderDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.actions.connection(store.tenantId, ['write_merchant_managed_fulfillment_orders']);
    const order = await this.actions.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled');

    const found = await this.fulfillmentOrders(connection, order.id);
    // Already held by us: say so plainly (Shopify would only answer with a long error)
    if (found.some((f) => (f.fulfillmentHolds as any[]).some((h) => h.handle === OUR_HOLD))) throw new ConflictException('This order is already on hold');
    const canHold = found.filter((f) => f.supportedActions.some((a: any) => a.action === 'HOLD'));
    if (!canHold.length) {
      if (found.some((f) => f.status === 'ON_HOLD')) throw new ConflictException('This order is already on hold');
      throw new ConflictException('Nothing to hold: the order has already shipped (or is closed)');
    }
    await this.actions.once(store, order, async () => {
      for (const f of canHold) {
        const hold = { reason: dto.reason, reasonNotes: dto.notes?.trim() || `On hold by ${store.name} in OmniDesk`, handle: OUR_HOLD, notifyMerchant: false };
        throwUserErrors((await shopifyGraphql(connection, Q.HOLD_FULFILLMENT, { id: f.id, hold })).fulfillmentOrderHold.userErrors);
      }
    });
    const why = HOLD_TEXT[dto.reason];
    await this.actions.record(store, userId, order, 'order.hold', dto.ticket_id, `put order ${order.order_number} on hold (${dto.reason.toLowerCase().replace(/_/g, ' ')})`, {
      dto,
      message: `We have put your order ${order.order_number} on hold ${why}. We will tell you as soon as it is released.`,
    });
    return { ok: true, message: `Order ${order.order_number} is on hold: the warehouse will not ship it until you release it.` };
  }

  async releaseHold(store: StoreContext, userId: string, orderId: string, dto: ReleaseHoldDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.actions.connection(store.tenantId, ['write_merchant_managed_fulfillment_orders']);
    const order = await this.actions.liveOrder(connection, orderId);

    const found = await this.fulfillmentOrders(connection, order.id);
    const ours = found
      .map((f) => ({ id: f.id as string, holdIds: (f.fulfillmentHolds as any[]).filter((h) => h.handle === OUR_HOLD).map((h) => h.id as string) }))
      .filter((f) => f.holdIds.length);
    if (!ours.length) {
      if (found.some((f) => f.status === 'ON_HOLD')) throw new ConflictException('This order is on hold for another reason (for example a fraud check). Release it in Shopify.');
      throw new ConflictException('This order is not on hold');
    }
    await this.actions.once(store, order, async () => {
      for (const f of ours) throwUserErrors((await shopifyGraphql(connection, Q.RELEASE_FULFILLMENT, { id: f.id, holdIds: f.holdIds })).fulfillmentOrderReleaseHold.userErrors);
    });
    await this.actions.record(store, userId, order, 'order.release', dto.ticket_id, `released the hold on order ${order.order_number}`, {
      dto,
      message: `Good news: your order ${order.order_number} is released and will be packed now.`,
    });
    return { ok: true, message: `Order ${order.order_number} released: the warehouse can ship it.` };
  }

  private async fulfillmentOrders(connection: Parameters<typeof shopifyGraphql>[0], orderId: string): Promise<any[]> {
    return (await shopifyGraphql(connection, Q.FULFILLMENT_ORDERS, { id: gid('Order', orderId) })).order?.fulfillmentOrders?.nodes ?? [];
  }

  // ---------------------------------------------------------------- the customer's email and phone

  async updateContact(store: StoreContext, userId: string, orderId: string, dto: OrderContactDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const email = dto.email?.trim().toLowerCase();
    const phone = dto.phone?.trim();
    if (!email && !phone) throw new BadRequestException('Enter the new email or phone');

    const connection = await this.actions.connection(store.tenantId, ['write_orders']);
    const order = await this.actions.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled');
    const customerId = order.raw.customer?.id;
    const change = clean({ email, phone });

    // The customer's profile too, when the app may (write_customers). It goes first: Shopify refuses an email another customer has.
    let profileChanged = false;
    if (customerId && (await this.mayUse(store.tenantId, ['write_customers']))) {
      const connectionForCustomers = await this.actions.connection(store.tenantId, ['write_customers']);
      await this.actions.once(store, order, async () =>
        throwUserErrors((await shopifyGraphql(connectionForCustomers, Q.UPDATE_CUSTOMER, { input: { id: gid('Customer', customerId), ...change } })).customerUpdate.userErrors),
      );
      profileChanged = true;
    }
    await this.actions.once(store, order, async () =>
      throwUserErrors((await shopifyGraphql(connection, Q.UPDATE_ORDER, { input: { id: gid('Order', order.id), ...change } })).orderUpdate.userErrors),
    );

    // OmniDesk's own copy of the customer: the new email joins their emails (orders are found by them), the phone replaces the old one
    if (dto.ticket_id) await this.updateOurContact(store, dto.ticket_id, email, phone);

    const did = [email ? `email to ${email}` : '', phone ? `phone to ${phone}` : ''].filter(Boolean).join(' and ');
    const done = [email ? `email changed to ${email}` : '', phone ? `phone changed to ${phone}` : ''].filter(Boolean).join(' and ');
    await this.actions.record(store, userId, order, 'order.contact', dto.ticket_id, `changed the ${did} on order ${order.order_number}`, {
      dto,
      message: `We have updated the ${[email ? 'email' : '', phone ? 'phone number' : ''].filter(Boolean).join(' and ')} on your order ${order.order_number}.`,
    });
    return { ok: true, message: `Order ${order.order_number}: ${done}.${customerId && !profileChanged ? ' The customer profile in Shopify was not changed (Shopify needs the "write customers" permission: reconnect Shopify).' : ''}` };
  }

  private async updateOurContact(store: StoreContext, ticketId: string, email?: string, phone?: string) {
    const contactId = await this.db.forTenant(store.tenantId, async (tx) => (await tx.tickets.findUnique({ where: { id: ticketId }, select: { contact_id: true } }))?.contact_id);
    if (!contactId) return;
    if (email) await this.emails.add(store.tenantId, contactId, email);
    if (phone) await this.db.forTenant(store.tenantId, (tx) => tx.contacts.update({ where: { id: contactId }, data: { phone } }));
  }

  /** Is this scope allowed on the shop's connection? (no error: a yes or a no) */
  private async mayUse(tenantId: string, scopes: string[]) {
    try {
      await this.actions.connection(tenantId, scopes);
      return true;
    } catch (e) {
      if (e instanceof BadRequestException && /Reconnect Shopify/.test(e.message)) return false;
      throw e;
    }
  }

  // ---------------------------------------------------------------- edit the items

  async editItems(store: StoreContext, userId: string, orderId: string, dto: EditItemsDto): Promise<OrderActionResult & { preview?: EditPreview }> {
    mustManageOrders(store);
    if (!dto.changes?.length && !dto.add?.length) throw new BadRequestException('Pick what to change');
    const connection = await this.actions.connection(store.tenantId, ['write_order_edits']);
    const order = await this.actions.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled, its items cannot change');
    if (order.status === 'shipped' || order.status === 'delivered') throw new ConflictException('This order has already shipped, its items cannot change (use Return instead)');

    const lines = order.raw.line_items;
    const ids = (dto.changes ?? []).map((c) => c.line_item_id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Each item can only be changed once in one edit');
    for (const change of dto.changes ?? []) {
      if (!lines.some((l: any) => String(l.id) === change.line_item_id)) throw new BadRequestException('One of the items is not in this order');
      if (change.quantity === undefined && !change.variant_id) throw new BadRequestException('Set a new quantity or a new size / variant for each changed item');
      if (change.variant_id && change.quantity === 0) throw new BadRequestException('To change the size the quantity must be at least 1 (to take the item out, set the quantity to 0 without a new size)');
    }

    const result = await this.actions.once(store, order, async () => {
      const begin = (await shopifyGraphql(connection, Q.EDIT_BEGIN, { id: gid('Order', order.id) })).orderEditBegin;
      throwUserErrors(begin.userErrors);
      let calculated = begin.calculatedOrder;
      const oldTotal = Number(calculated.totalPriceSet.shopMoney.amount); // what the order costs now, before this edit
      const first: any[] = calculated.lineItems.nodes;
      const addedLines: { id: string; title: string; quantity: number }[] = []; // Shopify does not list a just-added line in calculatedOrder
      const taken = new Set<string>();
      // The edit has its own ids for the lines: find each of ours by its variant (or its title)
      // (an existing line keeps its id at the end of the edit's id: that is exact even when two lines have the same variant)
      const editLine = (line: any) => {
        const variant = line.variant_id ? String(line.variant_id) : null;
        const found =
          first.find((c) => !taken.has(c.id) && String(c.id).endsWith(`/${line.id}`)) ??
          first.find((c) => !taken.has(c.id) && (variant ? String(c.variant?.id ?? '').endsWith(`/${variant}`) : c.title === line.title));
        if (!found) throw new ConflictException(`Could not find "${line.title}" in the edit, please try again`);
        taken.add(found.id);
        return found;
      };

      for (const change of dto.changes ?? []) {
        const line: any = lines.find((l: any) => String(l.id) === change.line_item_id);
        const target = editLine(line);
        const swap = !!change.variant_id;
        const quantity = swap ? 0 : change.quantity!; // swapping = take the old line out, add the new variant
        const set = (await shopifyGraphql(connection, Q.EDIT_SET_QUANTITY, { id: calculated.id, lineItemId: target.id, quantity, restock: true })).orderEditSetQuantity;
        throwUserErrors(set.userErrors);
        calculated = set.calculatedOrder;
        if (swap) {
          const added = (await shopifyGraphql(connection, Q.EDIT_ADD_VARIANT, { id: calculated.id, variantId: gid('ProductVariant', change.variant_id!), quantity: change.quantity ?? target.quantity })).orderEditAddVariant;
          throwUserErrors(added.userErrors);
          calculated = added.calculatedOrder;
          if (added.calculatedLineItem) addedLines.push(added.calculatedLineItem);
        }
      }
      for (const add of dto.add ?? []) {
        const added = (await shopifyGraphql(connection, Q.EDIT_ADD_VARIANT, { id: calculated.id, variantId: gid('ProductVariant', add.variant_id), quantity: add.quantity })).orderEditAddVariant;
        throwUserErrors(added.userErrors);
        calculated = added.calculatedOrder;
        if (added.calculatedLineItem) addedLines.push(added.calculatedLineItem);
      }

      const currency: string = calculated.totalPriceSet.shopMoney.currencyCode ?? order.currency;
      const newTotal = Number(calculated.totalPriceSet.shopMoney.amount);
      const preview: EditPreview = {
        currency,
        old_total: oldTotal,
        new_total: newTotal,
        difference: Math.round((newTotal - oldTotal) * 100) / 100,
        items: [...(calculated.lineItems.nodes as any[]), ...addedLines.filter((a) => !(calculated.lineItems.nodes as any[]).some((l) => l.id === a.id))].filter((l) => l.quantity > 0).map((l) => ({ title: l.title, quantity: l.quantity })),
      };
      if (dto.preview) return preview; // only looking: the edit is never committed (Shopify drops it)
      if (!preview.items.length) throw new BadRequestException('An order needs at least one item: cancel it instead');

      const commit = (await shopifyGraphql(connection, Q.EDIT_COMMIT, { id: calculated.id, notify: dto.notify ?? false, staffNote: `Edited by ${store.name} in OmniDesk` })).orderEditCommit;
      throwUserErrors(commit.userErrors);
      return preview;
    });

    const diff = result.difference;
    const owe = diff > 0 ? ` The customer still has to pay ${money(diff, result.currency)} more: send them an invoice or ask them to pay.` : diff < 0 ? ` ${money(-diff, result.currency)} goes back to the customer: use "Refund".` : '';
    if (dto.preview) return { ok: true, preview: result, message: `New total ${money(result.new_total, result.currency)} (was ${money(result.old_total, result.currency)}).${owe}` };

    const itemsText = result.items.map((i) => (i.quantity > 1 ? `${i.title} ×${i.quantity}` : i.title)).join(', ');
    const change = diff > 0 ? ` (${money(diff, result.currency)} more than before)` : diff < 0 ? ` (${money(-diff, result.currency)} less than before)` : '';
    await this.actions.record(store, userId, order, 'order.edit_items', dto.ticket_id, `changed the items of order ${order.order_number}: now ${itemsText}; new total ${money(result.new_total, result.currency)}${change}`, {
      dto,
      message: `We have updated your order ${order.order_number}. It now has: ${itemsText}. The new total is ${money(result.new_total, result.currency)}${change}.`,
    });
    return { ok: true, preview: result, message: `Order ${order.order_number} updated: now ${itemsText}.${owe}` };
  }

  // ---------------------------------------------------------------- return / exchange

  async createReturn(store: StoreContext, userId: string, orderId: string, dto: ReturnOrderDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    if (!dto.all && !dto.items?.length) throw new BadRequestException('Pick the items to return');
    const connection = await this.actions.connection(store.tenantId, ['write_returns']);
    const order = await this.actions.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled');

    // Only what already shipped can come back: each shipped line, and how many of it can still be returned
    const returnable: { fulfillmentLineItemId: string; lineItemId: string; quantity: number }[] = [];
    const nodes = (await shopifyGraphql(connection, Q.RETURNABLE, { orderId: gid('Order', order.id) })).returnableFulfillments?.nodes ?? [];
    for (const fulfillment of nodes) {
      for (const item of fulfillment.returnableFulfillmentLineItems.nodes) {
        returnable.push({ fulfillmentLineItemId: item.fulfillmentLineItem.id, lineItemId: String(item.fulfillmentLineItem.lineItem.id).split('/').pop()!, quantity: item.quantity });
      }
    }
    if (!returnable.length) throw new ConflictException('Nothing can be returned yet: the order has not shipped (use "Cancel" or "Edit items" instead), or it was already returned');

    // The reason for Shopify. No reason picked = UNKNOWN (Shopify needs a note for OTHER, so OTHER without one gets a plain note).
    const reasonOf = (reason?: string, note?: string) => ({ returnReason: reason ?? 'UNKNOWN', ...(reason === 'OTHER' && !note?.trim() ? { returnReasonNote: 'No details given' } : note?.trim() ? { returnReasonNote: note.trim() } : {}) });
    const ids = (dto.items ?? []).map((i) => i.line_item_id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Each item can only be returned once in one request (set its quantity instead)');
    for (const item of dto.items ?? []) if (!order.raw.line_items.some((l: any) => String(l.id) === item.line_item_id)) throw new BadRequestException('One of the items is not in this order');

    const titleOf = (lineItemId: string) => order.raw.line_items.find((l: any) => String(l.id) === lineItemId)?.title ?? 'Item';
    const returnLineItems: Record<string, unknown>[] = [];
    const names: string[] = [];
    if (dto.all) {
      for (const r of returnable) {
        returnLineItems.push({ fulfillmentLineItemId: r.fulfillmentLineItemId, quantity: r.quantity, ...reasonOf(dto.reason) });
        names.push(r.quantity > 1 ? `${titleOf(r.lineItemId)} ×${r.quantity}` : titleOf(r.lineItemId));
      }
    } else {
      for (const item of dto.items!) {
        let left = item.quantity;
        const lineReturnable = returnable.filter((r) => r.lineItemId === item.line_item_id);
        if (lineReturnable.reduce((sum, r) => sum + r.quantity, 0) < left) {
          throw new ConflictException(`Only ${lineReturnable.reduce((sum, r) => sum + r.quantity, 0)} of "${titleOf(item.line_item_id)}" can be returned (the rest has not shipped, or is already returned)`);
        }
        for (const r of lineReturnable) {
          const take = Math.min(left, r.quantity);
          if (take <= 0) continue;
          returnLineItems.push({ fulfillmentLineItemId: r.fulfillmentLineItemId, quantity: take, ...reasonOf(item.reason, item.note) });
          left -= take;
        }
        names.push(item.quantity > 1 ? `${titleOf(item.line_item_id)} ×${item.quantity}` : titleOf(item.line_item_id));
      }
    }
    const exchangeLineItems = (dto.exchange ?? []).map((e) => ({ variantId: gid('ProductVariant', e.variant_id), quantity: e.quantity }));

    await this.actions.once(store, order, async () => {
      const input = { orderId: gid('Order', order.id), returnLineItems, ...(exchangeLineItems.length ? { exchangeLineItems } : {}), notifyCustomer: dto.notify ?? false };
      throwUserErrors((await shopifyGraphql(connection, Q.CREATE_RETURN, { returnInput: input })).returnCreate.userErrors);
    });

    const what = exchangeLineItems.length ? 'a return and exchange' : 'a return';
    await this.actions.record(store, userId, order, 'order.return', dto.ticket_id, `started ${what} on order ${order.order_number}: ${words(names)}`, {
      dto,
      message: `We have started ${what} for your order ${order.order_number} (${words(names)}). We will send you the steps to send the items back.${exchangeLineItems.length ? ' Your replacement goes out once we get them.' : ''}`,
    });
    return { ok: true, message: `Return started on order ${order.order_number}: ${words(names)}.` };
  }

  // ---------------------------------------------------------------- discount code

  async giveDiscount(store: StoreContext, userId: string, orderId: string, dto: DiscountDto): Promise<OrderActionResult & { code: string }> {
    mustManageOrders(store);
    if (dto.percent === undefined && dto.amount === undefined) throw new BadRequestException('Give a percent or an amount');
    if (dto.percent !== undefined && dto.amount !== undefined) throw new BadRequestException('Give a percent or an amount, not both');
    const connection = await this.actions.connection(store.tenantId, ['write_discounts']);
    const order = await this.actions.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled');
    const customerId = order.raw.customer?.id;
    if (!customerId) throw new ConflictException('This order has no customer account in Shopify (guest checkout): a discount code cannot be limited to one person, so none is given');
    const currency = order.currency;
    const total = Number(order.raw.total_price);
    if (dto.amount !== undefined && dto.amount > total) throw new BadRequestException(`A discount cannot be more than the order's total (${money(total, currency)})`);
    if (dto.percent !== undefined && dto.percent > MAX_DISCOUNT_PERCENT) throw new BadRequestException(`A discount cannot be more than ${MAX_DISCOUNT_PERCENT}%`);

    const code = `SORRY-${randomBytes(3).toString('hex').toUpperCase()}`;
    const ends = new Date(Date.now() + (dto.days ?? 14) * 86_400_000);
    const value = dto.percent !== undefined ? { percentage: dto.percent / 100 } : { discountAmount: { amount: dto.amount!.toFixed(2), appliesOnEachItem: false } };
    await this.actions.once(store, order, async () => {
      const discount = {
        title: `${code} (OmniDesk, ${store.name})`,
        code,
        startsAt: new Date().toISOString(),
        endsAt: ends.toISOString(),
        context: { customers: { add: [gid('Customer', customerId)] } }, // only this customer
        customerGets: { value, items: { all: true } },
        appliesOncePerCustomer: true,
        usageLimit: 1,
      };
      throwUserErrors((await shopifyGraphql(connection, Q.CREATE_DISCOUNT, { discount })).discountCodeBasicCreate.userErrors);
    });

    const worth = dto.percent !== undefined ? `${dto.percent}% off` : `${money(dto.amount!, currency)} off`;
    await this.actions.record(store, userId, order, 'order.discount', dto.ticket_id, `gave the customer of order ${order.order_number} a discount code ${code} (${worth}, until ${dayText(ends)})`, {
      dto,
      message: `We are sorry for the trouble. Here is a discount code for your next order: ${code} (${worth}, one use, valid until ${dayText(ends)}).`,
    });
    return { ok: true, code, message: `Discount code ${code} created (${worth}, until ${dayText(ends)}).` };
  }

  // ---------------------------------------------------------------- store credit

  async giveCredit(store: StoreContext, userId: string, orderId: string, dto: StoreCreditDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.actions.connection(store.tenantId, ['write_store_credit_account_transactions']);
    const order = await this.actions.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled');
    const customerId = order.raw.customer?.id;
    if (!customerId) throw new ConflictException('This order has no customer account in Shopify (guest checkout): store credit needs an account');
    const total = Number(order.raw.total_price);
    if (dto.amount > total) throw new BadRequestException(`Store credit cannot be more than the order's total (${money(total, order.currency)})`);

    const credit = clean({ creditAmount: { amount: dto.amount.toFixed(2), currencyCode: order.currency }, expiresAt: dto.days ? new Date(Date.now() + dto.days * 86_400_000).toISOString() : undefined });
    await this.actions.once(store, order, async () =>
      throwUserErrors((await shopifyGraphql(connection, Q.CREDIT_STORE_CREDIT, { id: gid('Customer', customerId), credit })).storeCreditAccountCredit.userErrors),
    );

    const text = money(dto.amount, order.currency);
    await this.actions.record(store, userId, order, 'order.credit', dto.ticket_id, `added ${text} store credit for the customer of order ${order.order_number}`, {
      dto,
      message: `We have added ${text} store credit to your account. It is used automatically at checkout on your next order.`,
    });
    return { ok: true, message: `${text} store credit added to the customer's account.` };
  }

  // ---------------------------------------------------------------- macros: the same tools on the customer's last order

  /** Called when a macro is saved: only people who may change orders, and the settings must make sense */
  checkMacroActions(store: StoreContext, actions: { type: string; value: string }[]) {
    const mine = actions.filter((a) => isToolAction(a.type));
    if (!mine.length) return;
    mustManageOrders(store);
    for (const action of mine) {
      const options = action.type === 'shopify_note_last_order' || action.type === 'shopify_tag_last_order' ? {} : this.actions.options(action.value);
      if (action.type === 'shopify_note_last_order' && !action.value.trim()) throw new BadRequestException('The note macro needs the note text');
      if (action.type === 'shopify_tag_last_order' && !splitTags(action.value).length) throw new BadRequestException('The tag macro needs at least one tag, for example: gift, urgent');
      if (action.type === 'shopify_hold_last_order' && !(HOLD_REASONS as readonly string[]).includes(options.reason)) throw new BadRequestException('The hold macro needs a reason, for example {"reason": "INCORRECT_ADDRESS"}');
      if (action.type === 'shopify_return_last_order' && options.reason && !(RETURN_REASONS as readonly string[]).includes(options.reason)) throw new BadRequestException('The return reason is not valid');
      if (action.type === 'shopify_discount_last_order' && !(Number(options.percent) > 0 || Number(options.amount) > 0)) throw new BadRequestException('The discount macro needs a percent or an amount, for example {"percent": 10}');
      if (action.type === 'shopify_discount_last_order' && Number(options.percent) > MAX_DISCOUNT_PERCENT) throw new BadRequestException(`A discount cannot be more than ${MAX_DISCOUNT_PERCENT}%`);
      if (action.type === 'shopify_credit_last_order' && !(Number(options.amount) > 0)) throw new BadRequestException('The store credit macro needs an amount, for example {"amount": 500}');
    }
  }

  async runMacroAction(store: StoreContext, userId: string, ticketId: string, action: { type: ToolMacroAction; value: string }): Promise<OrderActionResult> {
    mustManageOrders(store);
    const order = await this.actions.lastOrderOf(store.tenantId, ticketId);
    const base = { ticket_id: ticketId };
    const options = action.type === 'shopify_note_last_order' || action.type === 'shopify_tag_last_order' ? {} : this.actions.options(action.value);

    switch (action.type) {
      case 'shopify_note_last_order':
        return this.noteAndTags(store, userId, order.id, { ...base, note: action.value.trim() });
      case 'shopify_tag_last_order':
        return this.noteAndTags(store, userId, order.id, { ...base, add_tags: splitTags(action.value) });
      case 'shopify_hold_last_order':
        return this.hold(store, userId, order.id, { ...base, reason: options.reason });
      case 'shopify_release_last_order':
        return this.releaseHold(store, userId, order.id, base);
      case 'shopify_return_last_order':
        return this.createReturn(store, userId, order.id, { ...base, all: true, reason: options.reason, notify: options.notify ?? false });
      case 'shopify_discount_last_order':
        return this.giveDiscount(store, userId, order.id, { ...base, percent: options.percent ? Number(options.percent) : undefined, amount: options.amount ? Number(options.amount) : undefined, days: options.days ? Number(options.days) : undefined });
      case 'shopify_credit_last_order':
        return this.giveCredit(store, userId, order.id, { ...base, amount: Number(options.amount) });
    }
  }
}
