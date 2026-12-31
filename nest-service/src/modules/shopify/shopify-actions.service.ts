import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { PlatformConfig } from '../../common/platform-config';
import { decryptSecrets, encryptSecrets } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { callApi } from '../channels/adapters/call-api';
import { MessagesService } from '../tickets/messages.service';
import { ContactEmailsService } from '../contact-emails/contact-emails.service';
import { RealtimeService } from '../realtime/realtime.service';
import { addActivity } from '../tickets/ticket-helpers';
import { ORDER_NOT_FOUND, orderForAi, sameEmail, sameOrderNumber } from './order-lookup';
import { asWebhookOrder, orderForPanel, OrderStatus, orderStatus, paidOnline, ShopOrder, shippingAmount } from './order-view';
import { CancelOrderDto, CreateOrderDto, DuplicateOrderDto, EditAddressDto, OrderItemDto, RefundOrderDto } from './shopify.dto';
import { ShopifyConnection, shopifyGraphql, throwUserErrors } from './shopify-client';
import * as Q from './shopify-queries';

/** What an order action tells the agent (shown as a message on the screen) */
export interface OrderActionResult {
  ok: true;
  message: string;
  money_moved?: boolean; // false = Shopify did not send any money (for example cash on delivery)
}

export const SHOPIFY_MACRO_ACTIONS = [
  'shopify_cancel_last_order',
  'shopify_duplicate_last_order',
  'shopify_edit_last_order_address',
  'shopify_refund_last_order_shipping',
  'shopify_partial_refund_last_order',
] as const;
export type ShopifyMacroAction = (typeof SHOPIFY_MACRO_ACTIONS)[number];
export const isShopifyAction = (type: string): type is ShopifyMacroAction => (SHOPIFY_MACRO_ACTIONS as readonly string[]).includes(type);

export const gid = (type: string, id: string | number | bigint) => (String(id).startsWith('gid://') ? String(id) : `gid://shopify/${type}/${id}`);
export const money = (amount: number, currency: string) => `${currency} ${amount.toFixed(2)}`;
/** Leaves out empty values, Shopify does not like "" */
export const clean = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/** Administrators, and custom roles that have "order_manage". Plain agents may not change orders. */
export function mustManageOrders(store: StoreContext) {
  if (store.role !== 'administrator' && !store.permissions?.includes('order_manage')) {
    throw new ForbiddenException('Only administrators (or roles with "Manage orders") can change Shopify orders');
  }
}

const itemsOfOrder = (raw: any): OrderItemDto[] =>
  (raw?.line_items ?? []).map((i: any) => ({ variant_id: i.variant_id ? String(i.variant_id) : undefined, title: i.title, price: i.price, quantity: i.quantity }));

const draftLine = (item: OrderItemDto, currency: string) =>
  item.variant_id
    ? { variantId: gid('ProductVariant', item.variant_id), quantity: item.quantity }
    : { title: item.title ?? 'Item', originalUnitPriceWithCurrency: { amount: item.price ?? '0.00', currencyCode: currency }, quantity: item.quantity };

/** An order read from Shopify just now (OmniDesk keeps no copy). `raw` has the shape of Shopify's order webhooks. */
interface LiveOrder {
  id: string; // Shopify's order id
  order_number: string; // "#1003"
  status: OrderStatus;
  currency: string;
  raw: ShopOrder;
}

const addressText = (a: any) => [a?.address1, a?.address2, a?.city, a?.province, a?.zip, a?.country_code ?? a?.country].filter(Boolean).join(', ') || 'no address';

/**
 * What an agent does to a Shopify order from the ticket: cancel, refund, change the address, duplicate, create.
 * Each one: permission → read the order from Shopify (live, OmniDesk keeps no copy of orders) → do it in Shopify → write what happened
 * (ticket note, audit log). If Shopify does not say "ok", nothing is written.
 */
@Injectable()
export class ShopifyActionsService {
  private readonly log = new Logger('ShopifyActions');
  private readonly running = new Set<string>(); // orders with a change in progress (a double click must not do it twice)
  private readonly renewing = new Map<string, Promise<ShopifyConnection>>(); // stores whose token is being renewed right now

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditLogsService,
    private readonly realtime: RealtimeService,
    private readonly config: PlatformConfig,
    private readonly emails: ContactEmailsService,
    private readonly messages: MessagesService,
  ) {}

  // ---------------------------------------------------------------- the five actions

  async cancel(store: StoreContext, userId: string, orderId: string, dto: CancelOrderDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.connection(store.tenantId, ['write_orders']);
    const order = await this.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is already cancelled');

    const refund = dto.refund ?? true;
    await this.once(store, order, async () => {
      const data = await shopifyGraphql(connection, Q.CANCEL_ORDER, {
        orderId: gid('Order', order.id),
        reason: dto.reason ?? 'CUSTOMER',
        refundMethod: refund ? { originalPaymentMethodsRefund: true } : null, // money back to the original payment method
        restock: dto.restock ?? true,
        notifyCustomer: dto.notify ?? false,
        staffNote: `Cancelled by ${store.name} in Synexa Desk`,
      });
      throwUserErrors(data.orderCancel.orderCancelUserErrors);
    });

    const moneyMoved = refund && paidOnline(order.raw);
    const told = `Your order ${order.order_number} has been cancelled.${moneyMoved ? ' Your refund is on its way to your original payment method, it can take a few days to show.' : ''}`;
    await this.record(store, userId, order, 'order.cancel', dto.ticket_id, `cancelled order ${order.order_number}`, { dto, message: told });

    return { ok: true, money_moved: moneyMoved, message: `Order ${order.order_number} cancelled.${refund && !moneyMoved ? ' No money moved by itself (not paid online, for example cash on delivery).' : ''}` };
  }

  async refund(store: StoreContext, userId: string, orderId: string, dto: RefundOrderDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.connection(store.tenantId, ['write_orders']);
    const order = await this.liveOrder(connection, orderId);
    const shipping = dto.shipping_amount ?? 0;
    const wholeOrder = dto.whole_order === true;
    if (!dto.items?.length && !shipping && !dto.amount && !wholeOrder) throw new BadRequestException('Pick what to refund: items, shipping or an amount');
    if ((dto.amount || wholeOrder) && (dto.items?.length || shipping)) throw new BadRequestException('Use either items and shipping, or one custom amount');
    if (dto.amount && wholeOrder) throw new BadRequestException('Use either one custom amount or the whole order');

    const shopifyId = gid('Order', order.id);
    // Putting a refunded item back in stock: Shopify wants the warehouse location the item ships from (needs the read_locations scope).
    // An item that has not shipped is "cancelled" (CANCEL), one that shipped comes back as a RETURN. Without the scope or the location the item is
    // refunded without restock, and the agent is told.
    const stock = dto.restock && dto.items?.length && connection.scopes?.includes('read_locations') ? await this.restockInfo(connection, shopifyId) : null;
    let notRestocked = false;
    const items = (dto.items ?? []).map((i) => {
      const lineItemId = gid('LineItem', i.line_item_id);
      if (!dto.restock) return { lineItemId, quantity: i.quantity, restockType: 'NO_RESTOCK' };
      const locationId = stock?.locations.get(lineItemId);
      if (!stock || !locationId) {
        notRestocked = true;
        return { lineItemId, quantity: i.quantity, restockType: 'NO_RESTOCK' };
      }
      return { lineItemId, quantity: i.quantity, restockType: (stock.unfulfilled.get(lineItemId) ?? 0) >= i.quantity ? 'CANCEL' : 'RETURN', locationId };
    });

    const done = await this.once(store, order, async () => {
      // 1. How much can still go back, and to which payments
      const found = (await shopifyGraphql(connection, Q.SUGGESTED_REFUND, { id: shopifyId, items, shipping: shipping > 0 ? shipping.toFixed(2) : null })).order;
      const suggested = found.suggestedRefund;
      const currency: string = suggested.amountSet.shopMoney.currencyCode ?? order.currency;
      const most = Number(suggested.maximumRefundableSet.shopMoney.amount);
      if (most <= 0) throw new ConflictException('Nothing is left to refund on this order');
      const custom = wholeOrder ? most : dto.amount; // the whole order = everything that is still refundable

      // 2. The money: the suggested payments, or (custom amount) the order's first successful payment
      let transactions: Record<string, unknown>[];
      if (custom) {
        if (custom > most) throw new BadRequestException(`You can refund up to ${money(most, currency)}`);
        const paid = found.transactions.find((t: any) => ['SALE', 'CAPTURE'].includes(t.kind) && t.status === 'SUCCESS');
        transactions = paid ? [{ orderId: shopifyId, parentId: paid.id, gateway: paid.gateway, kind: 'REFUND', amount: custom.toFixed(2) }] : [];
      } else {
        transactions = suggested.suggestedTransactions.map((t: any) => ({ orderId: shopifyId, parentId: t.parentTransaction?.id, gateway: t.gateway, kind: 'REFUND', amount: t.amountSet.shopMoney.amount }));
      }

      // 3. The refund itself
      const input = { orderId: shopifyId, note: dto.reason, notify: dto.notify ?? false, refundLineItems: items, ...(shipping > 0 ? { shipping: { amount: shipping.toFixed(2) } } : {}), transactions };
      // A new key for each refund the agent asks for (Shopify needs one; the same key twice would mean "the same refund")
      throwUserErrors((await shopifyGraphql(connection, Q.CREATE_REFUND, { input, idempotencyKey: randomUUID() })).refundCreate.userErrors);
      return { amount: custom ?? Number(suggested.amountSet.shopMoney.amount), currency, moneyMoved: transactions.length > 0 };
    });

    const text = money(done.amount, done.currency);
    await this.record(store, userId, order, 'order.refund', dto.ticket_id, `refunded ${text} on order ${order.order_number}`, {
      dto,
      message: `We have refunded ${text} for your order ${order.order_number}.${done.moneyMoved ? ' It can take a few days to show in your account.' : ''}`,
    });
    const shippedNote = notRestocked ? ' The items were not put back in stock (the warehouse location could not be read; try reconnecting Shopify): please update the stock in Shopify.' : '';
    return { ok: true, money_moved: done.moneyMoved, message: `Refunded ${text} on order ${order.order_number}.${done.moneyMoved ? '' : ' No money moved by itself (not paid online, for example cash on delivery): refund it by hand.'}${shippedNote}` };
  }

  async editAddress(store: StoreContext, userId: string, orderId: string, dto: EditAddressDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.connection(store.tenantId, ['write_orders']);
    const order = await this.liveOrder(connection, orderId);
    if (order.status === 'cancelled') throw new ConflictException('This order is cancelled, the address cannot change');

    const countryCode = dto.country_code.toUpperCase();
    // Shopify wants the state / province as a code ("PB", "CA")
    // A customer writing a new address in the chat rarely adds their name: keep the names the order already has (Shopify refuses an address without them)
    const oldAddress = order.raw.shipping_address;
    const address = clean({ firstName: dto.first_name || oldAddress?.first_name, lastName: dto.last_name || oldAddress?.last_name, address1: dto.address1, address2: dto.address2, city: dto.city, provinceCode: dto.province, zip: dto.zip, countryCode, phone: dto.phone });
    await this.once(store, order, async () => {
      throwUserErrors((await shopifyGraphql(connection, Q.UPDATE_ORDER, { input: { id: gid('Order', order.id), shippingAddress: address } })).orderUpdate.userErrors);
    });

    const next = clean({ first_name: dto.first_name, last_name: dto.last_name, address1: dto.address1, address2: dto.address2, city: dto.city, province_code: dto.province, zip: dto.zip, country_code: countryCode, phone: dto.phone });
    await this.record(store, userId, order, 'order.address', dto.ticket_id, `changed the shipping address of order ${order.order_number} (was: ${addressText(order.raw.shipping_address)}; now: ${addressText(next)})`, {
      dto,
      message: `The shipping address of your order ${order.order_number} has been updated to: ${addressText(next)}.`,
    });
    return { ok: true, message: `Shipping address of order ${order.order_number} changed.` };
  }

  async duplicate(store: StoreContext, userId: string, orderId: string, dto: DuplicateOrderDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const connection = await this.connection(store.tenantId, ['write_draft_orders']);
    const order = await this.liveOrder(connection, orderId);
    const raw: any = order.raw;
    const items = dto.items ?? itemsOfOrder(raw);
    if (!items.length) throw new BadRequestException('This order has no items to copy');

    const made = await this.once(store, order, () =>
      this.makeDraftOrder(connection, {
        items,
        currency: order.currency,
        email: raw.email ?? raw.customer?.email,
        customerId: raw.customer?.id,
        shippingAddress: raw.shipping_address ? clean({ firstName: raw.shipping_address.first_name, lastName: raw.shipping_address.last_name, address1: raw.shipping_address.address1, address2: raw.shipping_address.address2, city: raw.shipping_address.city, provinceCode: raw.shipping_address.province_code, zip: raw.shipping_address.zip, countryCode: raw.shipping_address.country_code, phone: raw.shipping_address.phone }) : undefined,
        paid: dto.paid ?? true, // a replacement is usually free
        invoice: dto.invoice ?? false,
        message: dto.message,
      }),
    );
    await this.record(store, userId, { order_number: made.name }, 'order.duplicate', dto.ticket_id, `created order ${made.name} as a copy of ${order.order_number}`, {
      dto,
      message: `We have created a new order ${made.name} for you (a replacement for ${order.order_number}).`,
    });
    return { ok: true, message: `Order ${made.name} created from ${order.order_number}.` };
  }

  async createOrder(store: StoreContext, userId: string, dto: CreateOrderDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const contact = await this.db.forTenant(store.tenantId, (tx) => tx.contacts.findUnique({ where: { id: dto.contact_id } }));
    if (!contact) throw new NotFoundException('Customer not found');
    if (dto.invoice && !contact.email) throw new BadRequestException('The customer has no email, so no invoice can be sent');
    if (dto.items.some((i) => !i.variant_id)) throw new BadRequestException('Pick a product for every line');
    const connection = await this.connection(store.tenantId, ['write_draft_orders']);

    const key = `${store.tenantId}:new:${contact.id}`;
    const made = await this.guard(key, () =>
      this.makeDraftOrder(connection, { items: dto.items, email: contact.email ?? undefined, customerId: contact.shopify_customer_id ?? undefined, paid: dto.paid ?? false, invoice: dto.invoice ?? false, message: dto.message }),
    );
    await this.record(store, userId, { order_number: made.name }, 'order.create', dto.ticket_id, `created order ${made.name} for ${contact.name}`, { dto, message: `We have created order ${made.name} for you.` });
    return { ok: true, message: `Order ${made.name} created.` };
  }

  /** The product list for the "New order" form */
  async products(store: StoreContext, search?: string) {
    mustManageOrders(store);
    const connection = await this.connection(store.tenantId, ['read_products']);
    const text = (search ?? '').replace(/["*\\]/g, '').trim();
    const data = await shopifyGraphql(connection, Q.FIND_PRODUCTS, { query: text ? `title:*${text}*` : null });
    return data.products.nodes.map((p: any) => ({
      id: p.id,
      title: p.title,
      variants: p.variants.nodes.map((v: any) => ({ id: v.id, title: v.title, sku: v.sku, price: v.price })),
    }));
  }

  /**
   * The customer's orders for the panel next to a ticket: asked from Shopify right now, once for each email of the customer.
   * One group per email (the default first), each with its orders newest first. An order is shown under one email only.
   */
  async listOrders(store: StoreContext, contactId: string) {
    const rows = await this.emails.list(store.tenantId, contactId);
    if (!rows.length) return [];
    let connection: ShopifyConnection;
    try {
      connection = await this.connection(store.tenantId, ['read_orders', 'write_orders'], true);
    } catch (e) {
      if (e instanceof BadRequestException) return []; // Shopify is not connected: the panel simply has no orders
      throw e;
    }
    const canChange = store.role === 'administrator' || !!store.permissions?.includes('order_manage');
    const found = await Promise.all(rows.map((row) => this.readOrders(connection, { query: `email:"${row.email.replace(/["\\]/g, '')}"` })));

    const seen = new Set<string>();
    const groups = rows.map((row, i) => ({
      email: row.email,
      is_default: row.is_default,
      default_chosen: row.default_chosen,
      verified: row.verified || found[i].length > 0,
      orders: found[i]
        .filter((order) => !seen.has(order.legacyResourceId) && !!seen.add(order.legacyResourceId))
        .map((order) => orderForPanel(asWebhookOrder(order), canChange))
        .sort((a, b) => String(b.ordered_at).localeCompare(String(a.ordered_at))),
    }));
    return groups.sort((a, b) => Number(b.default_chosen) - Number(a.default_chosen)); // the customer's chosen default first
  }

  /**
   * AI tool "find_order": the order with this number that belongs to this email, looked up in Shopify itself (not in our copy).
   * The number may be written in any format (#1003, 1003, EU-1003); a wrong email gives the same answer as a wrong number.
   */
  async findOrder(tenantId: string, orderNumber: string, email: string) {
    const connection = await this.connection(tenantId, ['read_orders', 'write_orders'], true);
    const safe = (text: string) => text.replace(/["\\]/g, '').trim();
    const digits = safe(orderNumber).replace(/^\D+/, '');
    // First by the number (exact order), then the newest orders of this email: the number may carry a prefix we do not know
    const searches = [`name:${digits}`, `email:"${safe(email)}"`];
    for (const query of searches) {
      const nodes = (await shopifyGraphql(connection, Q.FIND_ORDERS_NO_VARIANT, { query })).orders.nodes as any[];
      const order = nodes.find((o) => sameOrderNumber(orderNumber, o.name) && (sameEmail(o.email, email) || sameEmail(o.customer?.email, email)));
      if (order) return orderForAi(order);
    }
    return ORDER_NOT_FOUND;
  }

  /**
   * The order an AI suggestion is about (server side only: the AI never gets Shopify's id).
   * Same search and same number + email match as findOrder.
   */
  async findOrderForAction(tenantId: string, orderNumber: string, email: string) {
    const connection = await this.connection(tenantId, ['read_orders', 'write_orders'], true);
    const safe = (text: string) => text.replace(/["\\]/g, '').trim();
    const digits = safe(orderNumber).replace(/^\D+/, '');
    for (const query of [`name:${digits}`, `email:"${safe(email)}"`]) {
      const nodes = (await shopifyGraphql(connection, Q.FIND_ORDERS_NO_VARIANT, { query })).orders.nodes as any[];
      const order = nodes.find((o) => sameOrderNumber(orderNumber, o.name) && (sameEmail(o.email, email) || sameEmail(o.customer?.email, email)));
      if (order) {
        return {
          id: String(order.legacyResourceId),
          order_number: String(order.name),
          currency: String(order.currencyCode),
          total: Number(order.currentTotalPriceSet?.shopMoney?.amount ?? order.totalPriceSet?.shopMoney?.amount ?? 0),
          cancelled: !!order.cancelledAt,
          shipped: (order.fulfillments ?? []).length > 0,
        };
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- macros: the same actions on the customer's last order

  /** Called when a macro is saved: only people who may change orders, and the settings must make sense */
  checkMacroActions(store: StoreContext, actions: { type: string; value: string }[]) {
    const shopify = actions.filter((a) => isShopifyAction(a.type));
    if (!shopify.length) return;
    mustManageOrders(store);
    for (const action of shopify) {
      const options = this.options(action.value);
      if (action.type === 'shopify_partial_refund_last_order' && !(Number(options.amount) > 0)) throw new BadRequestException('The partial refund macro needs an amount, for example {"amount": 500}');
    }
  }

  async runMacroAction(store: StoreContext, userId: string, ticketId: string, action: { type: ShopifyMacroAction; value: string }, address?: EditAddressDto): Promise<OrderActionResult> {
    mustManageOrders(store);
    const order = await this.lastOrderOf(store.tenantId, ticketId);
    const options = this.options(action.value);
    const base = { ticket_id: ticketId };

    switch (action.type) {
      case 'shopify_cancel_last_order':
        return this.cancel(store, userId, order.id, { ...base, reason: 'CUSTOMER', restock: options.restock ?? true, notify: options.notify ?? false });
      case 'shopify_duplicate_last_order':
        return this.duplicate(store, userId, order.id, { ...base, paid: options.paid ?? true, invoice: options.invoice ?? false });
      case 'shopify_edit_last_order_address':
        if (!address) throw new BadRequestException('This macro needs the new shipping address');
        return this.editAddress(store, userId, order.id, { ...address, ...base });
      case 'shopify_refund_last_order_shipping': {
        const shipping = shippingAmount(order.raw);
        if (!shipping) throw new ConflictException('The last order has no shipping cost to refund');
        return this.refund(store, userId, order.id, { ...base, shipping_amount: shipping, notify: options.notify ?? false });
      }
      case 'shopify_partial_refund_last_order':
        return this.refund(store, userId, order.id, { ...base, amount: Number(options.amount), notify: options.notify ?? false });
    }
  }

  // ---------------------------------------------------------------- helpers

  // The macro's settings are saved as text (JSON): {"restock": true, "amount": 500}
  options(value: string): Record<string, any> {
    if (!value?.trim()) return {};
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // falls through
    }
    throw new BadRequestException('The macro settings are not valid');
  }

  /** The newest order of the ticket's customer, read from Shopify */
  /** The newest order of the ticket's customer, over ALL their emails (the same emails the order panel shows) */
  async lastOrderOf(tenantId: string, ticketId: string) {
    const contactId = await this.db.forTenant(tenantId, async (tx) => (await tx.tickets.findUnique({ where: { id: ticketId }, select: { contact_id: true } }))?.contact_id);
    const emails = contactId ? (await this.emails.list(tenantId, contactId)).map((row) => row.email) : [];
    const connection = await this.connection(tenantId, ['read_orders', 'write_orders'], true);
    let newest: any = null;
    for (const email of emails) {
      const [order] = await this.readOrders(connection, { query: `email:"${email.replace(/["\\]/g, '')}"`, first: 1 });
      if (order && (!newest || new Date(order.createdAt) > new Date(newest.createdAt))) newest = order;
    }
    if (!newest) throw new NotFoundException('No order found for this customer');
    return this.toLive(asWebhookOrder(newest));
  }

  /** Orders from Shopify. Without the read_products scope Shopify refuses the product variant of a line: ask again without it. */
  private async readOrders(connection: ShopifyConnection, variables: { query: string; first?: number }): Promise<any[]> {
    try {
      return (await shopifyGraphql(connection, Q.FIND_ORDERS, variables)).orders.nodes;
    } catch (e) {
      if (!/read_products/.test((e as Error).message)) throw e;
      return (await shopifyGraphql(connection, Q.FIND_ORDERS_NO_VARIANT, variables)).orders.nodes;
    }
  }

  /** For restocking: line item id → units not shipped yet, and line item id → the location it ships from */
  private async restockInfo(connection: ShopifyConnection, orderGid: string) {
    const order = (await shopifyGraphql(connection, Q.RESTOCK_INFO, { id: orderGid })).order;
    const unfulfilled = new Map<string, number>((order?.lineItems?.nodes ?? []).map((l: any) => [l.id, Number(l.unfulfilledQuantity ?? 0)]));
    const locations = new Map<string, string>();
    for (const fulfillmentOrder of order?.fulfillmentOrders?.nodes ?? []) {
      const location = fulfillmentOrder.assignedLocation?.location?.id;
      for (const line of fulfillmentOrder.lineItems?.nodes ?? []) if (location && !locations.has(line.lineItem.id)) locations.set(line.lineItem.id, location);
    }
    return { unfulfilled, locations };
  }

  /** One order, read from Shopify just now. `orderId` is Shopify's order id (the digits). */
  async liveOrder(connection: ShopifyConnection, orderId: string): Promise<LiveOrder> {
    if (!/^\d{1,20}$/.test(orderId)) throw new NotFoundException('Order not found');
    const variables = { id: gid('Order', orderId) };
    let found: any;
    try {
      found = (await shopifyGraphql(connection, Q.GET_ORDER, variables)).order;
    } catch (e) {
      if (!/read_products/.test((e as Error).message)) throw e;
      found = (await shopifyGraphql(connection, Q.GET_ORDER_NO_VARIANT, variables)).order;
    }
    if (!found) throw new NotFoundException('Order not found in Shopify');
    return this.toLive(asWebhookOrder(found));
  }

  private toLive(order: ShopOrder): LiveOrder {
    return { id: String(order.id), order_number: order.name, status: orderStatus(order), currency: order.currency ?? 'USD', raw: order };
  }

  /**
   * The shop's address and token, and a check that the app was allowed to do this when it was connected.
   * Shopify's tokens now expire (about every hour): a token that is about to expire is renewed here, with the refresh token.
   * `anyScope`: one of the scopes is enough (for example read_orders OR write_orders).
   */
  async connection(tenantId: string, scopes: string[], anyScope = false): Promise<ShopifyConnection> {
    const row = await this.db.forTenant(tenantId, (tx) => tx.integrations.findUnique({ where: { tenant_id_app_id: { tenant_id: tenantId, app_id: 'shopify' } } }));
    if (!row?.credentials_encrypted) throw new BadRequestException('Connect Shopify first (Settings → Integrations)');
    const settings = row.settings as { shop?: string; scope?: string; expires_at?: string };
    const allowed = (settings.scope ?? '').split(',').map((s) => s.trim());
    const missing = scopes.filter((s) => !allowed.includes(s));
    if (anyScope ? missing.length === scopes.length : missing.length) throw new BadRequestException(`Reconnect Shopify to allow this (missing: ${missing.join(', ')})`);

    const secrets = decryptSecrets<{ access_token: string; refresh_token?: string }>(row.credentials_encrypted);
    const shop = settings.shop ?? '';
    const expiresSoon = !!settings.expires_at && new Date(settings.expires_at).getTime() < Date.now() + 5 * 60_000;
    if (expiresSoon && secrets.refresh_token) return this.renewToken(tenantId, shop, settings, secrets.refresh_token, allowed);
    return { shop, token: secrets.access_token, scopes: allowed };
  }

  // Asks Shopify for a new access token (and a new refresh token) and saves both. One renewal at a time per store.
  private renewToken(tenantId: string, shop: string, settings: Record<string, unknown>, refreshToken: string, scopes: string[]): Promise<ShopifyConnection> {
    const running = this.renewing.get(tenantId);
    if (running) return running;

    const job = (async () => {
      const app = await this.config.shopifyApp();
      let fresh: { access_token: string; expires_in?: number; refresh_token?: string };
      try {
        fresh = await callApi(`${env.shopifyApiUrl || `https://${shop}`}/admin/oauth/access_token`, {
          method: 'POST',
          json: { client_id: app.apiKey, client_secret: app.apiSecret, grant_type: 'refresh_token', refresh_token: refreshToken },
        });
      } catch {
        throw new BadRequestException('Shopify would not renew the connection. Connect Shopify again.');
      }
      await this.db.forTenant(tenantId, (tx) =>
        tx.integrations.update({
          where: { tenant_id_app_id: { tenant_id: tenantId, app_id: 'shopify' } },
          data: {
            credentials_encrypted: encryptSecrets({ access_token: fresh.access_token, refresh_token: fresh.refresh_token ?? refreshToken }),
            settings: { ...settings, ...(fresh.expires_in ? { expires_at: new Date(Date.now() + fresh.expires_in * 1000).toISOString() } : {}) } as Prisma.InputJsonObject,
          },
        }),
      );
      return { shop, token: fresh.access_token, scopes };
    })().finally(() => this.renewing.delete(tenantId));

    this.renewing.set(tenantId, job);
    return job;
  }

  /** One change at a time per order */
  once<T>(store: StoreContext, order: { id: string }, work: () => Promise<T>) {
    return this.guard(`${store.tenantId}:${order.id}`, work);
  }

  private async guard<T>(key: string, work: () => Promise<T>) {
    if (this.running.has(key)) throw new ConflictException('Another change to this order is still running');
    this.running.add(key);
    try {
      return await work();
    } finally {
      this.running.delete(key);
    }
  }

  /** A draft with the items, optionally the invoice email, then the real order (paid, or payment pending) */
  private async makeDraftOrder(
    connection: ShopifyConnection,
    input: { items: OrderItemDto[]; currency?: string; email?: string; customerId?: string | number | bigint; shippingAddress?: Record<string, unknown>; paid: boolean; invoice: boolean; message?: string },
  ) {
    const draftInput = clean({
      lineItems: input.items.map((item) => draftLine(item, input.currency ?? 'USD')), // the currency is only used for a custom line (a copy of an old order has one)
      email: input.email,
      purchasingEntity: input.customerId ? { customerId: gid('Customer', input.customerId) } : undefined,
      shippingAddress: input.shippingAddress,
    });
    const created = (await shopifyGraphql(connection, Q.CREATE_DRAFT, { input: draftInput })).draftOrderCreate;
    throwUserErrors(created.userErrors);
    const draftId: string = created.draftOrder.id;

    try {
      if (input.invoice) {
        const sent = (await shopifyGraphql(connection, Q.SEND_INVOICE, { id: draftId, email: input.message ? { customMessage: input.message } : null })).draftOrderInvoiceSend;
        throwUserErrors(sent.userErrors);
      }
      const completed = (await shopifyGraphql(connection, Q.COMPLETE_DRAFT, { id: draftId, pending: !input.paid })).draftOrderComplete; // paid = created paid at once, else it waits for payment
      throwUserErrors(completed.userErrors);
      const order = completed.draftOrder.order;
      return { name: order.name as string, legacyId: String(order.legacyResourceId), total: order.totalPriceSet.shopMoney.amount as string, currency: order.totalPriceSet.shopMoney.currencyCode as string };
    } catch (e) {
      this.log.warn(`Draft order ${draftId} was left in Shopify (the order was not completed)`);
      throw e;
    }
  }

  // After Shopify said "ok": the audit log line, and a grey note in the ticket
  async record(store: StoreContext, userId: string, order: { order_number: string }, action: string, ticketId: string | undefined, text: string, tell?: { dto: { tell_in_chat?: boolean }; message: string }) {
    await this.audit.write(store, { action, entityType: 'order', name: order.order_number, userId }).catch((e) => this.log.warn(`Audit log: ${e}`));
    if (!ticketId) return;
    const note = await this.db.forTenant(store.tenantId, async (tx) => {
      const ticket = await tx.tickets.findUnique({ where: { id: ticketId }, select: { id: true } }); // only a ticket of this store
      return ticket ? addActivity(tx, store.tenantId, ticket.id, `${store.name} ${text}`) : null;
    });
    if (note) this.realtime.messageCreated(store.tenantId, note);

    // The customer is told in the same chat (a public reply from the agent who did it), unless the agent switched it off.
    // It goes out in the background: the agent does not wait for the customer's message to be delivered.
    if (note && tell && tell.dto.tell_in_chat !== false) this.tellCustomer(store, ticketId, tell.message);
  }

  /** After a failed delivery the message is tried again by itself, this long after each failure (3 more tries). Tests make it short. */
  retryWaitsMs = [5_000, 20_000, 60_000];
  private readonly firstTries = new Set<Promise<unknown>>(); // the messages that are being sent for the first time

  /**
   * Sends the message in the background. It shows "sending", then "sent" or "failed" in the ticket (live).
   * When it fails it is sent again by itself up to 3 times; if it still fails it stays "failed" and an agent can press Retry.
   */
  private tellCustomer(store: StoreContext, ticketId: string, text: string) {
    const firstTry = this.messages.send(store, ticketId, { kind: 'outgoing', content: text });
    const tracked: Promise<unknown> = firstTry.catch(() => undefined).finally(() => this.firstTries.delete(tracked));
    this.firstTries.add(tracked);
    (async () => {
      let sent = await firstTry;
      for (const waitMs of this.retryWaitsMs) {
        if (sent.delivery_status !== 'failed') return;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        sent = await this.messages.retry(store, ticketId, sent.id);
      }
    })().catch((e) => this.log.warn(`Message to the customer: ${e instanceof Error ? e.message : e}`));
  }

  /** Waits until the messages that are being sent for the first time are out (a macro's own message must come after them; tests too). Retries are not waited for. */
  async settled() {
    await Promise.all([...this.firstTries]);
  }
}
