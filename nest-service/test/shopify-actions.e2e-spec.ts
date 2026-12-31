import { asWebhookOrder, orderForPanel } from '../src/modules/shopify/order-view';
import { INestApplication } from '@nestjs/common';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { encryptSecrets } from '../src/common/security';
import { env } from '../src/config/env';
import { InboundService } from '../src/modules/channels/inbound.service';
import { OutboundService } from '../src/modules/channels/outbound.service';
import { ContactEmailsService } from '../src/modules/contact-emails/contact-emails.service';
import { MailService } from '../src/modules/mail/mail.service';
import { ShopifyActionsService } from '../src/modules/shopify/shopify-actions.service';
import { startFakeShopify } from './fake-shopify';
import { adminDb, api, cleanUp, startApp, TEST_AGENT } from './helpers';

// Cancel, refund, change address, duplicate, create order, and the macros that do them: against a pretend Shopify
describe('Shopify order actions', () => {
  let app: INestApplication;
  let shopify: Awaited<ReturnType<typeof startFakeShopify>>;
  let boss: ReturnType<typeof api>;
  let agent: ReturnType<typeof api>;
  let storeId: string;
  let inboxId: string;
  let contactId: string;
  let ticketId: string;
  let seq = 0;
  const fake = () => shopify.fake;
  const http = () => request(app.getHttpServer());

  // An order in the (pretend) shop. OmniDesk keeps no copy of orders: everything is read from Shopify.
  const seedOrder = (values: Record<string, unknown> = {}) => fake().addOrder(values);
  const isCancelled = (orderId: string) => !!fake().orders.get(orderId).cancelledAt;
  const notes = async (): Promise<string[]> =>
    (await boss.get(`/tickets/${ticketId}/messages`).expect(200)).body.filter((m: any) => m.kind === 'activity').map((m: any) => m.content as string);
  const auditActions = async () => {
    const db = await adminDb();
    try {
      return (await db.query(`SELECT action FROM audit_logs WHERE tenant_id = $1 ORDER BY id`, [storeId])).rows.map((r) => r.action as string);
    } finally {
      await db.end();
    }
  };
  const connectShopify = async (scope: string, extra: { settings?: object; secrets?: object } = {}) => {
    const db = await adminDb();
    try {
      await db.query(`DELETE FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [storeId]);
      await db.query(`INSERT INTO integrations (tenant_id, app_id, settings, credentials_encrypted) VALUES ($1, 'shopify', $2::jsonb, $3)`, [
        storeId,
        JSON.stringify({ shop: 'e2e-shop.myshopify.com', scope, ...extra.settings }),
        encryptSecrets({ access_token: 'e2e-shopify-token', ...extra.secrets }),
      ]);
    } finally {
      await db.end();
    }
  };
  const OLD_SCOPES = 'read_orders,write_orders,read_customers,read_products,read_draft_orders,write_draft_orders'; // before the extra order tools
  const ALL_SCOPES = `${OLD_SCOPES},write_order_edits,write_returns,write_merchant_managed_fulfillment_orders,write_customers,write_discounts,write_store_credit_account_transactions,read_locations`;

  beforeAll(async () => {
    shopify = await startFakeShopify();
    env.shopifyApiUrl = shopify.url;
    app = await startApp();

    const session = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
      .send({ name: 'E2E Order Boss', email: 'e2e-order-boss@example.com', password: 'password123', store_name: 'E2E Order Store' }).expect(201)).body;
    storeId = session.stores[0].tenant_id;
    boss = api(app, session.access_token, storeId);
    inboxId = (await boss.post('/inboxes', { name: 'E2E Order Web', channel_type: 'web', auto_assign: false }).expect(201)).body.id;

    const first = (await app.get(InboundService).receive({ inboxId, tenantId: storeId }, { sourceId: 'e2e-order-customer', name: 'E2E Sam Shopper', text: 'Where is my order?' }) as any).ticket;
    ticketId = first.id;
    contactId = first.contact_id;
    const db = await adminDb();
    await db.query(`UPDATE contacts SET email = 'e2e-shopper@example.com' WHERE id = $1`, [contactId]);
    await db.end();

    // A plain agent (no custom role): may not change orders
    await boss.post('/agents', { name: 'E2E Order Agent', email: 'e2e-order-agent@example.com' }).expect(201);
    const mail = [...app.get(MailService).recent].reverse().find((m) => m.to === 'e2e-order-agent@example.com')!;
    const agentToken = (await http().post('/auth/accept-invite').set('user-agent', TEST_AGENT).send({ token: mail.text.match(/token=([\w-]+)/)![1], password: 'password123' }).expect(200)).body.access_token;
    agent = api(app, agentToken, storeId);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await shopify.close();
    env.shopifyApiUrl = '';
    await cleanUp();
  });
  beforeEach(() => {
    fake().reset();
    fake().orders.clear();
  });

  it('needs Shopify connected with the right permissions, and the right person', async () => {
    const order = seedOrder();
    await boss.post(`/shopify/orders/${order}/cancel`, {}).expect(400); // not connected yet
    await connectShopify('read_orders,read_customers'); // an old connection that can only read
    expect((await boss.post(`/shopify/orders/${order}/cancel`, {}).expect(400)).body.message).toContain('Reconnect Shopify');
    await connectShopify(ALL_SCOPES);
    await agent.post(`/shopify/orders/${order}/cancel`, {}).expect(403); // a plain agent may not
    await boss.post('/shopify/orders/not-a-number/cancel', {}).expect(404);
    expect(fake().requests).toHaveLength(0); // Shopify heard nothing from any of these
    expect((await boss.post('/shopify/orders/999999/cancel', {}).expect(404)).body.message).toContain('not found in Shopify'); // a number Shopify does not know
  });

  it('cancel: reads the order from Shopify, cancels it there, writes a ticket note and an audit line; a second cancel is refused', async () => {
    const order = seedOrder();
    const res = (await boss.post(`/shopify/orders/${order}/cancel`, { ticket_id: ticketId, restock: true, notify: true }).expect(201)).body;
    expect(res).toMatchObject({ ok: true, money_moved: true });

    const sent = fake().of('orderCancel')[0];
    expect(sent.token).toBe('e2e-shopify-token');
    expect(sent.variables).toMatchObject({ orderId: expect.stringMatching(/^gid:\/\/shopify\/Order\/10\d+$/), reason: 'CUSTOMER', refundMethod: { originalPaymentMethodsRefund: true }, restock: true, notifyCustomer: true });
    expect(fake().requests.map((r) => r.operation)).toEqual(['order', 'orderCancel']); // the order is read first, live
    expect(isCancelled(order)).toBe(true);
    expect((await notes()).some((n) => n.includes('cancelled order #10'))).toBe(true);
    expect(await auditActions()).toContain('order.cancel');

    await boss.post(`/shopify/orders/${order}/cancel`, {}).expect(409);
    expect(fake().of('orderCancel')).toHaveLength(1);
  });

  it('the customer is told in the chat about an action, unless the agent switched it off', async () => {
    const told = async () => {
      await app.get(ShopifyActionsService).settled(); // the customer's message goes out in the background
      return ((await boss.get(`/tickets/${ticketId}/messages`).expect(200)).body as any[]).filter((m) => m.kind === 'outgoing').map((m) => m.content as string);
    };
    const before = (await told()).length;

    const quiet = seedOrder();
    await boss.post(`/shopify/orders/${quiet}/cancel`, { ticket_id: ticketId, tell_in_chat: false }).expect(201);
    expect(await told()).toHaveLength(before); // switched off: nothing sent

    const order = seedOrder();
    await boss.post(`/shopify/orders/${order}/cancel`, { ticket_id: ticketId }).expect(201);
    const after = await told();
    expect(after).toHaveLength(before + 1);
    expect(after[after.length - 1]).toMatch(/^Your order #10\d+ has been cancelled\. Your refund is on its way/);
  });

  it('the message to the customer goes out in the background; when it fails it is tried 3 more times by itself, then stays "failed"', async () => {
    const actions = app.get(ShopifyActionsService);
    actions.retryWaitsMs = [0, 0, 0];
    const send = jest.spyOn(app.get(OutboundService) as any, 'send').mockRejectedValue(new Error('E2E: the channel is down'));
    try {
      await boss.post(`/shopify/orders/${seedOrder()}/cancel`, { ticket_id: ticketId }).expect(201); // the agent is not kept waiting for the message
      await actions.settled();
      for (let i = 0; i < 200 && send.mock.calls.length < 4; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      await new Promise((resolve) => setTimeout(resolve, 500)); // the last "failed" is saved
      expect(send).toHaveBeenCalledTimes(4); // the first try + 3 by itself
      const outgoing = ((await boss.get(`/tickets/${ticketId}/messages`).expect(200)).body as any[]).filter((m) => m.kind === 'outgoing');
      expect(outgoing[outgoing.length - 1]).toMatchObject({ delivery_status: 'failed' }); // an agent can still press Retry
    } finally {
      send.mockRestore();
      actions.retryWaitsMs = [5_000, 20_000, 60_000];
    }
  });

  it('cancel: when Shopify says no nothing is written; cash on delivery moves no money', async () => {
    const order = seedOrder();
    fake().problems.orderCancel = 'Order was already fulfilled';
    const res = await boss.post(`/shopify/orders/${order}/cancel`, { ticket_id: ticketId }).expect(422);
    expect(res.body.message).toBe('Order was already fulfilled');
    expect(isCancelled(order)).toBe(false);

    fake().reset();
    const cod = seedOrder({ displayFinancialStatus: 'PENDING' });
    const done = (await boss.post(`/shopify/orders/${cod}/cancel`, {}).expect(201)).body;
    expect(done.money_moved).toBe(false);
    expect(done.message).toContain('No money moved');
  });

  it('cancel: two clicks at the same time cancel once', async () => {
    const order = seedOrder();
    fake().delayMs = 400;
    const [a, b] = await Promise.all([boss.post(`/shopify/orders/${order}/cancel`, {}), boss.post(`/shopify/orders/${order}/cancel`, {})]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(fake().of('orderCancel')).toHaveLength(1);
  });

  it('Shopify not answering: tries once more, then says so', async () => {
    const order = seedOrder();
    fake().serverErrors = 1;
    await boss.post(`/shopify/orders/${order}/cancel`, {}).expect(201); // the second try worked
    expect(fake().requests.map((r) => r.operation)).toEqual(['order', 'order', 'orderCancel']); // the first read failed, the retry worked

    fake().reset();
    const other = seedOrder();
    fake().serverErrors = 2;
    const res = await boss.post(`/shopify/orders/${other}/cancel`, {}).expect(502);
    expect(res.body.message).toContain('Shopify');
    expect(isCancelled(other)).toBe(false);
  }, 30_000);

  it('refund: items (with restock), a custom amount, limits, and nothing-to-refund', async () => {
    const order = seedOrder();
    await boss.post(`/shopify/orders/${order}/refund`, {}).expect(400); // nothing picked
    await boss.post(`/shopify/orders/${order}/refund`, { amount: 10, shipping_amount: 5 }).expect(400); // two ways at once

    const items = (await boss.post(`/shopify/orders/${order}/refund`, { ticket_id: ticketId, items: [{ line_item_id: '901', quantity: 1 }], shipping_amount: 250, restock: true, reason: 'Broken', notify: true }).expect(201)).body;
    expect(items.message).toContain('PKR 100.00');
    expect(fake().of('refundCreate')[0].query).toContain('@idempotent(key: $idempotencyKey)'); // Shopify refuses a refund without it
    expect(fake().of('refundCreate')[0].variables.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    const input = fake().of('refundCreate')[0].variables.input;
    expect(input).toMatchObject({
      orderId: expect.stringContaining('gid://shopify/Order/'),
      note: 'Broken',
      notify: true,
      refundLineItems: [{ lineItemId: 'gid://shopify/LineItem/901', quantity: 1, restockType: 'CANCEL', locationId: 'gid://shopify/Location/5' }], // not shipped yet: restocked at the location it ships from
      shipping: { amount: '250.00' },
      transactions: [{ gateway: 'bogus', kind: 'REFUND', parentId: 'gid://shopify/OrderTransaction/1', amount: '100.00' }],
    });
    expect((await notes()).some((n) => n.includes('refunded PKR 100.00'))).toBe(true);

    // A custom amount: paid back to the order's first payment
    fake().reset();
    await boss.post(`/shopify/orders/${order}/refund`, { amount: 300 }).expect(201);
    expect(fake().of('refundCreate')[0].variables.input.transactions).toEqual([expect.objectContaining({ parentId: 'gid://shopify/OrderTransaction/1', amount: '300.00' })]);
    await boss.post(`/shopify/orders/${order}/refund`, { amount: 600 }).expect(400); // more than the 500.00 that is left
    fake().maxRefundable = '0.00';
    await boss.post(`/shopify/orders/${order}/refund`, { amount: 5 }).expect(409);
    expect(await auditActions()).toContain('order.refund');
  });

  it('refund with restock: unshipped = CANCEL, shipped = RETURN (both at the item\'s location); without the permission the refund still goes through and the agent is told; "whole order" refunds what is left', async () => {
    const line = (id: string, unfulfilledQuantity: number) => ({ id: `gid://shopify/LineItem/${id}`, title: 'Red Shirt', quantity: 2, unfulfilledQuantity, originalUnitPriceSet: { shopMoney: { amount: '1500.00', currencyCode: 'PKR' } }, variant: { legacyResourceId: '12' } });
    const lineItems = () => fake().of('refundCreate').slice(-1)[0].variables.input.refundLineItems;
    const shipped = (await boss.post(`/shopify/orders/${seedOrder({ lineItems: { nodes: [line('902', 0)] } })}/refund`, { items: [{ line_item_id: '902', quantity: 1 }], restock: true }).expect(201)).body;
    expect(lineItems()).toEqual([{ lineItemId: 'gid://shopify/LineItem/902', quantity: 1, restockType: 'RETURN', locationId: 'gid://shopify/Location/5' }]);
    expect(shipped.message).not.toContain('not put back in stock');

    await boss.post(`/shopify/orders/${seedOrder()}/refund`, { items: [{ line_item_id: '901', quantity: 1 }] }).expect(201); // no restock asked
    expect(lineItems()).toEqual([{ lineItemId: 'gid://shopify/LineItem/901', quantity: 1, restockType: 'NO_RESTOCK' }]);

    // An old connection without the location permission: the money goes back, the items are not restocked, the agent is told
    await connectShopify(ALL_SCOPES.replace(',read_locations', ''));
    try {
      const res = (await boss.post(`/shopify/orders/${seedOrder()}/refund`, { items: [{ line_item_id: '901', quantity: 1 }], restock: true }).expect(201)).body;
      expect(res.message).toContain('not put back in stock');
      expect(lineItems()).toEqual([{ lineItemId: 'gid://shopify/LineItem/901', quantity: 1, restockType: 'NO_RESTOCK' }]);
    } finally {
      await connectShopify(ALL_SCOPES);
    }

    // The whole order: everything that is still refundable (500.00 in the pretend shop), no items
    fake().reset();
    const whole = seedOrder();
    await boss.post(`/shopify/orders/${whole}/refund`, { whole_order: true, reason: 'AI suggested' }).expect(201);
    const input = fake().of('refundCreate')[0].variables.input;
    expect(input.refundLineItems).toEqual([]);
    expect(input.transactions).toEqual([expect.objectContaining({ parentId: 'gid://shopify/OrderTransaction/1', amount: '500.00' })]);
    await boss.post(`/shopify/orders/${whole}/refund`, { whole_order: true, amount: 10 }).expect(400);
    await boss.post(`/shopify/orders/${whole}/refund`, { whole_order: true, items: [{ line_item_id: '901', quantity: 1 }] }).expect(400);
    fake().maxRefundable = '0.00';
    await boss.post(`/shopify/orders/${whole}/refund`, { whole_order: true }).expect(409);
  });

  it('an AI refund suggestion without an amount: approving it refunds the whole order', async () => {
    const order = seedOrder();
    const db = await adminDb();
    let proposalId: string;
    try {
      proposalId = (await db.query(
        `INSERT INTO ai_action_proposals (tenant_id, ticket_id, action, order_id, order_number, amount, currency, reason) VALUES ($1, $2, 'refund_order', $3, $4, NULL, 'PKR', 'Wrong size') RETURNING id`,
        [storeId, ticketId, order, `#${order}`],
      )).rows[0].id;
    } finally {
      await db.end();
    }
    const approved = (await boss.post(`/captain/proposals/${proposalId}/approve`).expect(201)).body;
    expect(JSON.stringify(approved)).toContain('Refunded');
    expect(fake().of('refundCreate')[0].variables.input.transactions).toEqual([expect.objectContaining({ amount: '500.00' })]);
  });

  it('change address: an address without a name (written in the chat) keeps the names the order already has', async () => {
    const order = seedOrder();
    await boss.post(`/shopify/orders/${order}/shipping-address`, { address1: 'New Road 9', city: 'Karachi', country_code: 'PK', first_name: '', last_name: '' }).expect(201);
    expect(fake().of('orderUpdate')[0].variables.input.shippingAddress).toMatchObject({ firstName: 'Sam', lastName: 'Shopper', address1: 'New Road 9' });
  });

  it('change address: changes it in Shopify and tells the ticket; a cancelled order is refused', async () => {
    const order = seedOrder();
    const address = { first_name: 'Sam', address1: 'New Road 9', city: 'Karachi', province: 'SD', zip: '74000', country_code: 'pk', phone: '+92 300 1112223' };
    await boss.post(`/shopify/orders/${order}/shipping-address`, { ...address, address1: '' }).expect(400); // address is required
    await boss.post(`/shopify/orders/${order}/shipping-address`, { ...address, ticket_id: ticketId }).expect(201);

    expect(fake().of('orderUpdate')[0].variables.input).toMatchObject({ id: expect.stringContaining('gid://shopify/Order/'), shippingAddress: { address1: 'New Road 9', city: 'Karachi', provinceCode: 'SD', countryCode: 'PK', phone: '+92 300 1112223' } });
    expect(fake().orders.get(order).shippingAddress).toMatchObject({ address1: 'New Road 9', countryCodeV2: 'PK' });
    const note = (await notes()).find((n) => n.includes('shipping address'))!;
    expect(note).toContain('Old Street 1');
    expect(note).toContain('New Road 9');

    const cancelled = seedOrder({ cancelledAt: '2026-12-02T10:00:00Z' });
    await boss.post(`/shopify/orders/${cancelled}/shipping-address`, address).expect(409);
  });

  it('duplicate: a draft with the same items, then the real order (paid, or payment pending + invoice)', async () => {
    const order = seedOrder();
    const res = (await boss.post(`/shopify/orders/${order}/duplicate`, { ticket_id: ticketId }).expect(201)).body;
    expect(res.message).toMatch(/Order #\d+ created from #10\d+/);

    expect(fake().requests.map((r) => r.operation)).toEqual(['order', 'draftOrderCreate', 'draftOrderComplete']); // the order is read, then a free replacement: created (already paid)
    expect(fake().of('draftOrderCreate')[0].variables.input).toMatchObject({
      lineItems: [{ variantId: 'gid://shopify/ProductVariant/11', quantity: 2 }],
      email: 'e2e-shopper@example.com',
      purchasingEntity: { customerId: 'gid://shopify/Customer/555' },
      shippingAddress: { address1: 'Old Street 1', countryCode: 'PK' },
    });
    expect(fake().of('draftOrderComplete')[0].variables.pending).toBe(false); // paid: not waiting for payment

    // The new order is in Shopify now, so the panel (asked live) shows it
    const listed = (await boss.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body.flatMap((g: any) => g.orders);
    expect(listed.some((o: any) => /^#20\d\d$/.test(o.order_number))).toBe(true);

    fake().reset();
    await boss.post(`/shopify/orders/${order}/duplicate`, { paid: false, invoice: true, message: 'Please pay', items: [{ variant_id: '12', quantity: 1 }, { title: 'Gift wrap', price: '100.00', quantity: 1 }] }).expect(201);
    expect(fake().requests.map((r) => r.operation)).toEqual(['order', 'draftOrderCreate', 'draftOrderInvoiceSend', 'draftOrderComplete']);
    expect(fake().of('draftOrderCreate')[0].variables.input.lineItems).toEqual([
      { variantId: 'gid://shopify/ProductVariant/12', quantity: 1 },
      { title: 'Gift wrap', originalUnitPriceWithCurrency: { amount: '100.00', currencyCode: 'PKR' }, quantity: 1 },
    ]);
    expect(fake().of('draftOrderInvoiceSend')[0].variables.email).toEqual({ customMessage: 'Please pay' });
    expect(fake().of('draftOrderComplete')[0].variables.pending).toBe(true); // payment pending
    expect(await auditActions()).toContain('order.duplicate');
  });

  it('create order: the customer, the products; and the products list', async () => {
    const products = (await boss.get('/shopify/products?search=blue').expect(200)).body;
    expect(products[0]).toMatchObject({ title: 'Blue Shirt', variants: [{ id: 'gid://shopify/ProductVariant/11', price: '1500.00' }] });
    expect(fake().of('products')[0].variables.query).toBe('title:*blue*');

    await boss.post('/shopify/orders', { contact_id: contactId, items: [{ title: 'No product', quantity: 1 }] }).expect(400); // a line needs a product
    await boss.post('/shopify/orders', { contact_id: '11111111-1111-4111-8111-111111111111', items: [{ variant_id: '11', quantity: 1 }] }).expect(404);

    const res = (await boss.post('/shopify/orders', { ticket_id: ticketId, contact_id: contactId, items: [{ variant_id: 'gid://shopify/ProductVariant/11', title: 'Blue Shirt', quantity: 3 }], paid: false, invoice: true }).expect(201)).body;
    expect(res.message).toMatch(/Order #\d+ created/);
    expect(fake().of('draftOrderCreate')[0].variables.input).toMatchObject({ lineItems: [{ variantId: 'gid://shopify/ProductVariant/11', quantity: 3 }], email: 'e2e-shopper@example.com' });
    expect(fake().of('draftOrderComplete')[0].variables.pending).toBe(true); // payment pending
    expect((await notes()).some((n) => n.includes('created order #'))).toBe(true);
    await agent.post('/shopify/orders', { contact_id: contactId, items: [{ variant_id: '11', quantity: 1 }] }).expect(403);
  });

  it('an expiring token is renewed with the refresh token (and saved); a refused renewal says to connect again', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    await connectShopify(ALL_SCOPES, { settings: { expires_at: past }, secrets: { refresh_token: 'e2e-refresh-1' } });
    const order = seedOrder();
    await boss.post(`/shopify/orders/${order}/shipping-address`, { address1: 'Renewed Road 1', city: 'Lahore', country_code: 'PK' }).expect(201);

    expect(fake().of('oauth')[0].variables).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'e2e-refresh-1' });
    expect(fake().of('orderUpdate')[0].token).toBe('e2e-renewed-token'); // the new token was used

    // Both new tokens are saved: the next call needs no renewal
    fake().reset();
    await boss.post(`/shopify/orders/${order}/shipping-address`, { address1: 'Renewed Road 2', city: 'Lahore', country_code: 'PK' }).expect(201);
    expect(fake().of('oauth')).toHaveLength(0);
    expect(fake().of('orderUpdate')[0].token).toBe('e2e-renewed-token');

    // The refresh token no longer works
    await connectShopify(ALL_SCOPES, { settings: { expires_at: past }, secrets: { refresh_token: 'e2e-refresh-1' } });
    fake().refreshWorks = false;
    const refused = await boss.post(`/shopify/orders/${order}/shipping-address`, { address1: 'X', city: 'Y', country_code: 'PK' }).expect(400);
    expect(refused.body.message).toContain('Connect Shopify again');
    await connectShopify(ALL_SCOPES);
  });

  it('an old non-expiring token is explained, not a mystery error', async () => {
    await connectShopify(ALL_SCOPES, { secrets: { access_token: 'e2e-old-token' } });
    fake().oldToken = 'e2e-old-token';
    const order = seedOrder();
    const res = await boss.post(`/shopify/orders/${order}/cancel`, {}).expect(400);
    expect(res.body.message).toContain('old kind of connection');
    await connectShopify(ALL_SCOPES);
  });

  it('the panel list: asked from Shopify right now, with what the forms need; a plain agent sees it without the buttons', async () => {
    const order = seedOrder();
    const groups = (await boss.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body;
    expect(groups).toHaveLength(1); // one email, one group
    expect(groups[0]).toMatchObject({ email: 'e2e-shopper@example.com', is_default: true, verified: true });
    const listed = groups[0].orders;
    expect(fake().of('orders')[0].variables.query).toBe('email:"e2e-shopper@example.com"');
    expect(listed.find((o: any) => o.id === order)).toMatchObject({
      order_number: `#${order}`, title: 'Blue Shirt ×2', total: '3000.00', currency: 'PKR', status: 'processing',
      can_change: true, paid_online: true, shipping_amount: 250, shipping_address: { address1: 'Old Street 1', province_code: 'PB', country_code: 'PK' },
      items: [{ id: '901', variant_id: '11', title: 'Blue Shirt', quantity: 2 }],
    });
    expect(listed[0].raw).toBeUndefined(); // never the whole Shopify payload
    expect((await agent.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body[0].orders[0].can_change).toBe(false);

    seedOrder({ cancelledAt: '2026-12-02T10:00:00Z' });
    const two = (await boss.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body[0].orders;
    expect(two.map((o: any) => o.status)).toEqual(['cancelled', 'processing']); // newest first
  });

  it('the panel list works without the read_products scope (the lines just have no product variant)', async () => {
    seedOrder();
    fake().noProductsScope = true;
    const listed = (await boss.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body[0].orders;
    expect(listed).toHaveLength(1);
    expect(fake().of('orders')).toHaveLength(2); // first with the variant (refused), then without it
  });

  it('the panel list is empty (and Shopify hears nothing) when Shopify is not connected or the customer has no email', async () => {
    seedOrder();
    const db = await adminDb();
    const noEmail = (await db.query(`INSERT INTO contacts (tenant_id, name) VALUES ($1, 'E2E No Email Shopper') RETURNING id`, [storeId])).rows[0].id;
    await db.end();
    expect((await boss.get(`/shopify/orders?contact_id=${noEmail}`).expect(200)).body).toEqual([]);

    const gone = await adminDb();
    await gone.query(`DELETE FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [storeId]);
    await gone.end();
    expect((await boss.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body).toEqual([]);
    expect(fake().requests).toHaveLength(0);
    await connectShopify(ALL_SCOPES);
  });

  describe('macros', () => {
    const makeMacro = (actions: { type: string; value: string }[], as = boss) => as.post('/macros', { name: `E2E Order Macro ${++seq}`, visibility: 'public', actions });

    it('only people who may change orders can save one, and rules can never have one', async () => {
      const actions = [{ type: 'shopify_cancel_last_order', value: '' }, { type: 'send_message', value: 'Cancelled for you' }];
      await makeMacro(actions, agent).expect(403);
      await makeMacro(actions).expect(201);
      await makeMacro([{ type: 'shopify_partial_refund_last_order', value: '' }]).expect(400); // an amount is needed
      await boss.post('/automations', { name: 'E2E bad rule', event: 'ticket_created', conditions: [], actions: [{ type: 'shopify_cancel_last_order', value: '' }] }).expect(400);
    });

    it('cancel last order: Shopify first, then the macro\'s message', async () => {
      seedOrder();
      const macro = (await makeMacro([{ type: 'shopify_cancel_last_order', value: '{"restock":false}' }, { type: 'send_message', value: 'E2E: we cancelled your order' }]).expect(201)).body;
      await boss.post(`/macros/${macro.id}/run`, { ticket_id: ticketId }).expect(200);

      expect(fake().of('orderCancel')[0].variables).toMatchObject({ restock: false, refundMethod: { originalPaymentMethodsRefund: true } });
      const messages = (await boss.get(`/tickets/${ticketId}/messages`).expect(200)).body;
      expect(messages.some((m: any) => m.kind === 'outgoing' && m.content === 'E2E: we cancelled your order')).toBe(true);
      expect((await notes()).some((n) => n.includes('cancelled order'))).toBe(true);
      expect(await auditActions()).toContain('order.cancel');
    });

    it('when Shopify says no, the message is not sent', async () => {
      seedOrder();
      fake().problems.orderCancel = 'Cannot cancel this order';
      const macro = (await makeMacro([{ type: 'shopify_cancel_last_order', value: '' }, { type: 'send_message', value: 'E2E: this must not go out' }]).expect(201)).body;
      await boss.post(`/macros/${macro.id}/run`, { ticket_id: ticketId }).expect(422);
      const messages = (await boss.get(`/tickets/${ticketId}/messages`).expect(200)).body;
      expect(messages.some((m: any) => m.content === 'E2E: this must not go out')).toBe(false);
    });

    it('refund shipping, partial refund, duplicate, and edit address (the address is typed when it runs)', async () => {
      seedOrder();
      const run = async (actions: { type: string; value: string }[], body: object = {}) => {
        const macro = (await makeMacro(actions).expect(201)).body;
        return boss.post(`/macros/${macro.id}/run`, { ticket_id: ticketId, ...body });
      };

      await run([{ type: 'shopify_refund_last_order_shipping', value: '' }]).then((r) => expect(r.status).toBe(200));
      expect(fake().of('refundCreate')[0].variables.input.shipping).toEqual({ amount: '250.00' });

      fake().reset();
      await run([{ type: 'shopify_partial_refund_last_order', value: '{"amount": 120}' }]).then((r) => expect(r.status).toBe(200));
      expect(fake().of('refundCreate')[0].variables.input.transactions[0].amount).toBe('120.00');

      fake().reset();
      await run([{ type: 'shopify_duplicate_last_order', value: '{"paid": false}' }]).then((r) => expect(r.status).toBe(200));
      expect(fake().of('draftOrderComplete')[0].variables.pending).toBe(true); // payment pending

      fake().reset();
      expect((await run([{ type: 'shopify_edit_last_order_address', value: '' }])).status).toBe(400); // no address given
      const address = { address1: 'Macro Lane 5', city: 'Multan', country_code: 'PK' };
      expect((await run([{ type: 'shopify_edit_last_order_address', value: '' }], { shipping_address: address })).status).toBe(200);
      expect(fake().of('orderUpdate')[0].variables.input.shippingAddress).toMatchObject({ address1: 'Macro Lane 5', city: 'Multan' });
    });

    it("the last order is the newest over ALL the customer's emails (not only the main one)", async () => {
      fake().orders.clear();
      const older = seedOrder({ email: 'e2e-shopper@example.com' }); // on the main email
      const newer = seedOrder({ email: 'e2e-second@example.com', customer: { legacyResourceId: '556', email: 'e2e-second@example.com' } }); // on a second email
      const db = await adminDb();
      try {
        await db.query(`INSERT INTO contact_emails (tenant_id, contact_id, email) VALUES ($1, $2, 'e2e-second@example.com')`, [storeId, contactId]);
        const macro = (await makeMacro([{ type: 'shopify_partial_refund_last_order', value: '{"amount": 10}' }]).expect(201)).body;
        await boss.post(`/macros/${macro.id}/run`, { ticket_id: ticketId }).expect(200);
        expect(fake().of('refundCreate')[0].variables.input.orderId).toBe(`gid://shopify/Order/${newer}`);
        expect(older).not.toBe(newer);
      } finally {
        await db.query(`DELETE FROM contact_emails WHERE contact_id = $1 AND email = 'e2e-second@example.com'`, [contactId]);
        await db.end();
      }
    });

    it('a customer with no order gets a clear answer', async () => {
      fake().orders.clear(); // Shopify has no order for this customer
      const macro = (await makeMacro([{ type: 'shopify_cancel_last_order', value: '' }]).expect(201)).body;
      const res = await boss.post(`/macros/${macro.id}/run`, { ticket_id: ticketId }).expect(404);
      expect(res.body.message).toContain('No order');
    });
  });

  // ---------------------------------------------------------------- the extra order tools
  describe('more order tools', () => {
    const post = (orderId: string, path: string, body: object = {}, as = boss) => as.post(`/shopify/orders/${orderId}/${path}`, { ticket_id: ticketId, ...body });
    const told = async () => {
      await app.get(ShopifyActionsService).settled(); // the customer's message goes out in the background
      return ((await boss.get(`/tickets/${ticketId}/messages`).expect(200)).body as any[]).filter((m) => m.kind === 'outgoing').map((m) => m.content as string);
    };
    const shipped = { displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ displayStatus: 'IN_TRANSIT', deliveredAt: null, updatedAt: '2026-12-02T10:00:00Z', trackingInfo: [] }] };
    const makeMacro = (actions: { type: string; value: string }[], as = boss) => as.post('/macros', { name: `E2E Tool Macro ${++seq}`, visibility: 'public', actions });
    const runMacro = (id: string) => boss.post(`/macros/${id}/run`, { ticket_id: ticketId });

    it('every tool needs a person who may change orders, and the permission Shopify must have given', async () => {
      const order = seedOrder();
      const bodies: [string, object][] = [
        ['note-tags', { note: 'x' }], ['hold', { reason: 'OTHER' }], ['release-hold', {}], ['contact', { email: 'a@b.co' }],
        ['edit-items', { changes: [{ line_item_id: '901', quantity: 1 }] }], ['return', { items: [{ line_item_id: '901', quantity: 1 }] }], ['discount', { percent: 5 }], ['store-credit', { amount: 5 }],
      ];
      for (const [path, body] of bodies) await post(order, path, body, agent).expect(403); // a plain agent may not

      await connectShopify(OLD_SCOPES); // connected before these tools existed
      try {
        const missing: Record<string, string> = {
          hold: 'write_merchant_managed_fulfillment_orders', 'release-hold': 'write_merchant_managed_fulfillment_orders', 'edit-items': 'write_order_edits',
          return: 'write_returns', discount: 'write_discounts', 'store-credit': 'write_store_credit_account_transactions',
        };
        for (const [path, body] of bodies.filter(([p]) => missing[p])) {
          const res = await post(order, path, body).expect(400);
          expect(res.body.message).toContain('Reconnect Shopify');
          expect(res.body.message).toContain(missing[path]);
        }
        await post(order, 'note-tags', { note: 'still works with write_orders' }).expect(201); // needs only write_orders
        expect(fake().of('fulfillmentOrderHold')).toHaveLength(0);
      } finally {
        await connectShopify(ALL_SCOPES);
      }
    });

    it('note and tags: added under the old note, tags once, removed on request; the customer is never told', async () => {
      const order = seedOrder({ note: 'Fragile', tags: ['vip'] });
      const before = (await told()).length;

      await post(order, 'note-tags', { note: '  Gift wrap please ', add_tags: ['gift', 'VIP', 'urgent'] }).expect(201);
      const first = fake().of('orderUpdate')[0].variables.input;
      expect(first.note).toBe('Fragile\nGift wrap please (E2E Order Boss)');
      expect(first.tags).toEqual(['vip', 'gift', 'urgent']); // "VIP" was already there
      expect(fake().orders.get(order).tags).toEqual(['vip', 'gift', 'urgent']);

      await post(order, 'note-tags', { remove_tags: ['Gift', 'nothing-like-this'] }).expect(201);
      expect(fake().orders.get(order).tags).toEqual(['vip', 'urgent']);
      expect(fake().orders.get(order).note).toContain('Gift wrap please'); // the note was not touched

      fake().reset();
      const again = await post(order, 'note-tags', { add_tags: ['urgent'] }).expect(201);
      expect(again.body.message).toContain('already has these tags');
      expect(fake().of('orderUpdate')).toHaveLength(0); // nothing to change: Shopify heard nothing

      await post(order, 'note-tags', {}).expect(400);
      await post(order, 'note-tags', { note: '' }).expect(400);
      await post(order, 'note-tags', { add_tags: ['x'.repeat(41)] }).expect(400);
      await post(order, 'note-tags', { add_tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }).expect(400);
      await post('999999', 'note-tags', { note: 'x' }).expect(404);
      await post('not-a-number', 'note-tags', { note: 'x' }).expect(404);

      fake().problems.orderUpdate = 'Note is too long';
      await post(order, 'note-tags', { note: 'will fail' }).expect(422);
      expect(fake().orders.get(order).note).not.toContain('will fail');

      expect(await told()).toHaveLength(before); // a note and tags are for the team
      expect((await notes()).some((n) => n.includes('added a note') && n.includes('Gift wrap please'))).toBe(true);
      expect(await auditActions()).toContain('order.note');
    });

    it('hold: the warehouse is stopped, the customer told; release lifts only our hold', async () => {
      const order = seedOrder();
      const before = (await told()).length;
      const res = await post(order, 'hold', { reason: 'INCORRECT_ADDRESS', notes: 'Customer will send a new address' }).expect(201);
      expect(res.body.message).toContain('on hold');
      expect(fake().of('fulfillmentOrderHold')[0].variables).toMatchObject({ hold: { reason: 'INCORRECT_ADDRESS', reasonNotes: 'Customer will send a new address', handle: 'omnidesk', notifyMerchant: false } });
      expect((await told()).slice(before).join(' ')).toContain('while we check the delivery address with you');

      await post(order, 'hold', { reason: 'OTHER' }).expect(409); // already on hold
      await post(order, 'hold', { reason: 'NO_SUCH_REASON' }).expect(400);
      await post(order, 'hold', {}).expect(400);

      await post(order, 'release-hold').expect(201);
      expect(fake().of('fulfillmentOrderReleaseHold')[0].variables.holdIds).toEqual(['gid://shopify/FulfillmentHold/1']);
      expect((await told()).pop()).toContain('is released and will be packed now');
      await post(order, 'release-hold').expect(409); // not on hold any more
      expect(await auditActions()).toEqual(expect.arrayContaining(['order.hold', 'order.release']));

      // A hold that is not ours (for example a fraud check) is never lifted by us
      const other = seedOrder();
      await post(other, 'hold', { reason: 'OTHER' }).expect(201);
      const fo = fake().fulfillmentOrders.get(other)![0];
      fo.fulfillmentHolds = [{ id: 'gid://shopify/FulfillmentHold/99', handle: 'fraud-app', reason: 'HIGH_RISK_OF_FRAUD' }];
      const res2 = await post(other, 'release-hold').expect(409);
      expect(res2.body.message).toContain('another reason');
      expect(fake().of('fulfillmentOrderReleaseHold')).toHaveLength(1); // only the first release
    });

    it('hold: a shipped or cancelled order cannot be held, and when Shopify says no nothing is sent to the customer', async () => {
      const done = seedOrder(shipped);
      expect((await post(done, 'hold', { reason: 'OTHER' }).expect(409)).body.message).toContain('already shipped');
      const gone = seedOrder({ cancelledAt: '2026-12-01T10:00:00Z' });
      await post(gone, 'hold', { reason: 'OTHER' }).expect(409);

      const order = seedOrder();
      const before = (await told()).length;
      fake().problems.fulfillmentOrderHold = 'Cannot hold this fulfillment order';
      const res = await post(order, 'hold', { reason: 'OTHER' }).expect(422);
      expect(res.body.message).toContain('Cannot hold');
      expect(await told()).toHaveLength(before);
    });

    it("contact: the order's and the customer's email and phone are fixed; OmniDesk learns the new email too", async () => {
      const order = seedOrder();
      const res = await post(order, 'contact', { email: 'E2E-New.Email@Example.com', phone: '+92 300 1234567' }).expect(201);
      expect(res.body.message).toContain('e2e-new.email@example.com');
      expect(fake().of('customerUpdate')[0].variables.input).toEqual({ id: 'gid://shopify/Customer/555', email: 'e2e-new.email@example.com', phone: '+92 300 1234567' });
      expect(fake().of('orderUpdate')[0].variables.input).toMatchObject({ email: 'e2e-new.email@example.com', phone: '+92 300 1234567' });
      expect(fake().orders.get(order).email).toBe('e2e-new.email@example.com');

      const db = await adminDb();
      try {
        const emails = (await db.query(`SELECT email FROM contact_emails WHERE contact_id = $1`, [contactId])).rows.map((r) => r.email);
        expect(emails).toContain('e2e-new.email@example.com');
        expect((await db.query(`SELECT phone FROM contacts WHERE id = $1`, [contactId])).rows[0].phone).toBe('+92 300 1234567');
      } finally {
        await db.end();
      }
      expect((await told()).pop()).toContain('email and phone number on your order');

      await post(order, 'contact', {}).expect(400);
      await post(order, 'contact', { email: 'not-an-email' }).expect(400);
      await post(order, 'contact', { phone: 'abc' }).expect(400);

      // Shopify refuses the customer (the email belongs to someone else): the order is not changed either
      fake().reset();
      fake().problems.customerUpdate = 'Email has already been taken';
      await post(order, 'contact', { email: 'taken@example.com' }).expect(422);
      expect(fake().of('orderUpdate')).toHaveLength(0);

      // Without the "write customers" permission only the order changes, and the message says so
      fake().reset();
      await connectShopify(OLD_SCOPES);
      try {
        const partial = await post(order, 'contact', { phone: '+92 311 7654321' }).expect(201);
        expect(fake().of('customerUpdate')).toHaveLength(0);
        expect(fake().of('orderUpdate')).toHaveLength(1);
        expect(partial.body.message).toContain('reconnect Shopify');
      } finally {
        await connectShopify(ALL_SCOPES);
        const cleanup = await adminDb(); // this test must not leave the new email / phone on the customer for the tests after it
        await cleanup.query(`DELETE FROM contact_emails WHERE contact_id = $1 AND email = 'e2e-new.email@example.com'`, [contactId]);
        await cleanup.query(`UPDATE contacts SET phone = NULL WHERE id = $1`, [contactId]);
        await cleanup.end();
      }
      expect(await auditActions()).toContain('order.contact');
    });

    it('edit items: a preview changes nothing; then quantity, swapping a size, adding and removing are saved with the new total', async () => {
      const order = seedOrder(); // 2 × Blue Shirt (variant 11, line 901) at 1500 = 3000
      fake().variantPrices['12'] = '1800.00';
      const before = (await told()).length;

      const preview = (await post(order, 'edit-items', { preview: true, changes: [{ line_item_id: '901', quantity: 1 }] }).expect(201)).body;
      expect(preview.preview).toMatchObject({ currency: 'PKR', old_total: 3000, new_total: 1500, difference: -1500 });
      expect(preview.message).toContain('Refund');
      expect(fake().of('orderEditCommit')).toHaveLength(0);
      expect(fake().orders.get(order).totalPriceSet.shopMoney.amount).toBe('3000.00'); // untouched
      expect(await told()).toHaveLength(before);

      // size S → M: the old line goes to 0, the new size is added with the same quantity
      const swap = (await post(order, 'edit-items', { changes: [{ line_item_id: '901', variant_id: '12' }] }).expect(201)).body;
      expect(swap.preview).toMatchObject({ new_total: 3600, difference: 600, items: [{ title: 'Variant 12', quantity: 2 }] });
      expect(swap.message).toContain('still has to pay');
      expect(fake().of('orderEditCommit')[0].variables).toMatchObject({ notify: false, staffNote: 'Edited by E2E Order Boss in Synexa Desk' });
      expect(fake().orders.get(order).totalPriceSet.shopMoney.amount).toBe('3600.00');
      expect((await told()).pop()).toMatch(/It now has: Variant 12 ×2\. The new total is PKR 3600\.00 \(PKR 600\.00 more than before\)/);

      // add another item
      fake().reset();
      const added = (await post(order, 'edit-items', { add: [{ variant_id: '11', quantity: 1 }] }).expect(201)).body;
      expect(added.preview.new_total).toBe(5100);
      expect(fake().orders.get(order).lineItems.nodes).toHaveLength(2);

      // take one item out completely, and ask Shopify to email the customer
      fake().reset();
      const lines = fake().orders.get(order).lineItems.nodes;
      const lineId = String(lines[0].id).split('/').pop()!;
      const removed = (await post(order, 'edit-items', { notify: true, changes: [{ line_item_id: lineId, quantity: 0 }] }).expect(201)).body;
      expect(removed.preview.items).toHaveLength(1);
      expect(fake().of('orderEditCommit')[0].variables.notify).toBe(true);
      expect(await auditActions()).toContain('order.edit_items');
      expect((await notes()).some((n) => n.includes('changed the items of order'))).toBe(true);
    });

    it('edit items: wrong input, a cancelled order, the last item and a "no" from Shopify are all refused', async () => {
      const order = seedOrder();
      const before = (await told()).length;
      await post(order, 'edit-items', {}).expect(400); // nothing to change
      await post(order, 'edit-items', { changes: [] }).expect(400);
      await post(order, 'edit-items', { changes: [{ line_item_id: '424242', quantity: 1 }] }).expect(400); // not in this order
      await post(order, 'edit-items', { changes: [{ line_item_id: '901' }] }).expect(400); // neither quantity nor variant
      await post(order, 'edit-items', { changes: [{ line_item_id: '901', quantity: -1 }] }).expect(400);
      await post(order, 'edit-items', { changes: [{ line_item_id: '901', quantity: 100000 }] }).expect(400);
      await post(order, 'edit-items', { add: [{ variant_id: '11', quantity: 0 }] }).expect(400);
      await post(order, 'edit-items', { changes: [{ line_item_id: '901', variant_id: '12', quantity: 0 }] }).expect(400); // a size swap with nothing to swap
      const last = await post(order, 'edit-items', { changes: [{ line_item_id: '901', quantity: 0 }] }).expect(400);
      expect(last.body.message).toContain('at least one item');
      expect(fake().of('orderEditCommit')).toHaveLength(0);

      const gone = seedOrder({ cancelledAt: '2026-12-01T10:00:00Z' });
      await post(gone, 'edit-items', { changes: [{ line_item_id: '901', quantity: 1 }] }).expect(409);
      await post('999999', 'edit-items', { changes: [{ line_item_id: '901', quantity: 1 }] }).expect(404);

      fake().problems.orderEditCommit = 'Cannot edit a fulfilled item';
      const no = await post(order, 'edit-items', { changes: [{ line_item_id: '901', quantity: 1 }] }).expect(422);
      expect(no.body.message).toContain('Cannot edit');
      expect(fake().orders.get(order).totalPriceSet.shopMoney.amount).toBe('3000.00');
      expect(await told()).toHaveLength(before);
    });

    it('return and exchange: only shipped items, each with a reason, and the replacement for an exchange', async () => {
      const order = seedOrder(shipped); // 2 × Blue Shirt shipped
      const before = (await told()).length;
      const res = await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1, reason: 'SIZE_TOO_SMALL', note: 'too tight' }], exchange: [{ variant_id: '12', quantity: 1 }] }).expect(201);
      expect(res.body.message).toContain('Blue Shirt');
      expect(fake().of('returnCreate')[0].variables.returnInput).toEqual({
        orderId: `gid://shopify/Order/${order}`,
        returnLineItems: [{ fulfillmentLineItemId: 'gid://shopify/FulfillmentLineItem/901', quantity: 1, returnReason: 'SIZE_TOO_SMALL', returnReasonNote: 'too tight' }],
        exchangeLineItems: [{ variantId: 'gid://shopify/ProductVariant/12', quantity: 1 }],
        notifyCustomer: false,
      });
      expect((await told()).slice(before).join(' ')).toContain('a return and exchange');

      fake().reset();
      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1 }] }).expect(201);
      expect(fake().of('returnCreate')[0].variables.returnInput.returnLineItems[0]).toMatchObject({ returnReason: 'UNKNOWN' }); // no reason given (Shopify wants a note for OTHER, so it is not used as the default)
      expect(fake().of('returnCreate')[0].variables.returnInput).not.toHaveProperty('exchangeLineItems');

      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 3 }] }).expect(409).then((r) => expect(r.body.message).toContain('Only 2'));
      await post(order, 'return', {}).expect(400);
      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 0 }] }).expect(400);
      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1, reason: 'BECAUSE' }] }).expect(400);

      const everything = await post(order, 'return', { all: true, reason: 'DEFECTIVE' }).expect(201);
      expect(fake().of('returnCreate').pop()!.variables.returnInput.returnLineItems).toEqual([{ fulfillmentLineItemId: 'gid://shopify/FulfillmentLineItem/901', quantity: 2, returnReason: 'DEFECTIVE' }]);
      expect(everything.body.message).toContain('Blue Shirt ×2');

      const notShipped = seedOrder();
      const early = await post(notShipped, 'return', { items: [{ line_item_id: '901', quantity: 1 }] }).expect(409);
      expect(early.body.message).toContain('has not shipped');
      const gone = seedOrder({ ...shipped, cancelledAt: '2026-12-01T10:00:00Z' });
      await post(gone, 'return', { items: [{ line_item_id: '901', quantity: 1 }] }).expect(409);

      fake().problems.returnCreate = 'This item is not eligible for a return';
      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1 }] }).expect(422);
      expect(await auditActions()).toContain('order.return');
    });


    it('found on the real store: a reason OTHER gets a note, the same line twice, cancelled and shipped orders, two lines of one size, an added item in the list', async () => {
      // return: OTHER without a note (Shopify refuses that), an unknown line, the same line twice
      const order = seedOrder(shipped);
      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1, reason: 'OTHER' }], tell_in_chat: false }).expect(201);
      expect(fake().of('returnCreate').pop()!.variables.returnInput.returnLineItems[0]).toMatchObject({ returnReason: 'OTHER', returnReasonNote: 'No details given' });
      await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1, reason: 'OTHER', note: 'Changed mind' }], tell_in_chat: false }).expect(201);
      expect(fake().of('returnCreate').pop()!.variables.returnInput.returnLineItems[0]).toMatchObject({ returnReasonNote: 'Changed mind' });
      await post(order, 'return', { all: true, reason: 'OTHER', tell_in_chat: false }).expect(201);
      expect(fake().of('returnCreate').pop()!.variables.returnInput.returnLineItems[0]).toMatchObject({ returnReason: 'OTHER', returnReasonNote: 'No details given' });
      expect((await post(order, 'return', { items: [{ line_item_id: '999', quantity: 1 }] }).expect(400)).body.message).toContain('not in this order');
      expect((await post(order, 'return', { items: [{ line_item_id: '901', quantity: 1 }, { line_item_id: '901', quantity: 1 }] }).expect(400)).body.message).toContain('only be returned once');

      // a cancelled order: contact, discount and credit are refused (like the buttons, which are hidden)
      const gone = seedOrder({ cancelledAt: '2026-12-01T10:00:00Z' });
      await post(gone, 'contact', { email: 'late@example.com' }).expect(409);
      await post(gone, 'discount', { percent: 10 }).expect(409);
      await post(gone, 'store-credit', { amount: 10 }).expect(409);
      expect(fake().of('discountCodeBasicCreate')).toHaveLength(0);

      // discount: nothing given has its own message
      expect((await post(seedOrder(), 'discount', {}).expect(400)).body.message).toBe('Give a percent or an amount');

      // edit items: a shipped order is refused (also adding), the same line twice
      const done = seedOrder(shipped);
      expect((await post(done, 'edit-items', { changes: [{ line_item_id: '901', quantity: 1 }] }).expect(409)).body.message).toContain('already shipped');
      await post(done, 'edit-items', { add: [{ variant_id: '12', quantity: 1 }] }).expect(409);
      const plain = seedOrder();
      expect((await post(plain, 'edit-items', { changes: [{ line_item_id: '901', quantity: 1 }, { line_item_id: '901', quantity: 3 }] }).expect(400)).body.message).toContain('only be changed once');

      // edit items: two lines of the same size: the right line is changed (the edit's line id ends with the order's line id)
      const line = (id: string, quantity: number, currentQuantity = quantity) => ({ id: `gid://shopify/LineItem/${id}`, title: 'Blue Shirt', quantity, currentQuantity, originalUnitPriceSet: { shopMoney: { amount: '1500.00' } }, variant: { legacyResourceId: '11' } });
      const twin = seedOrder({ lineItems: { nodes: [line('901', 1), line('902', 2)] } });
      fake().reset();
      await post(twin, 'edit-items', { changes: [{ line_item_id: '902', quantity: 5 }], tell_in_chat: false }).expect(201);
      expect(fake().of('orderEditSetQuantity')[0].variables).toMatchObject({ lineItemId: 'gid://shopify/CalculatedLineItem/902', quantity: 5 });

      // edit items: the old total and the swap quantity are what the order is NOW (after an earlier edit: 3 → 1), not what it was
      const edited = seedOrder({ lineItems: { nodes: [line('901', 3, 1)] } });
      const preview = (await post(edited, 'edit-items', { preview: true, add: [{ variant_id: '12', quantity: 2 }] }).expect(201)).body.preview;
      expect(preview.old_total).toBe(1500); // 1 × 1500, not 3 × 1500
      expect(preview.new_total).toBe(4500);
      expect(preview.items.map((i: any) => `${i.title}×${i.quantity}`)).toEqual(['Blue Shirt×1', 'Variant 12×2']); // the added item is listed too
      fake().reset();
      await post(edited, 'edit-items', { changes: [{ line_item_id: '901', variant_id: '12' }], tell_in_chat: false }).expect(201);
      expect(fake().of('orderEditAddVariant')[0].variables.quantity).toBe(1); // the swap keeps the current quantity (1), not the original (3)
    });

    it('the panel shows what an order is now: the total after edits, the current quantity, no removed line', () => {
      const node = { legacyResourceId: '1', name: '#1', totalPriceSet: { shopMoney: { amount: '1500.00', currencyCode: 'PKR' } }, currentTotalPriceSet: { shopMoney: { amount: '500.00', currencyCode: 'PKR' } }, lineItems: { nodes: [{ id: 'gid://shopify/LineItem/1', title: 'Shirt', quantity: 3, currentQuantity: 1, originalUnitPriceSet: { shopMoney: { amount: '500.00' } } }, { id: 'gid://shopify/LineItem/2', title: 'Hat', quantity: 2, currentQuantity: 0, originalUnitPriceSet: { shopMoney: { amount: '10.00' } } }] } };
      const panel = orderForPanel(asWebhookOrder(node), true);
      expect(panel.total).toBe('500.00');
      expect(panel.items.map((i: any) => `${i.title}×${i.quantity}`)).toEqual(['Shirt×1']);
      expect(panel.title).toBe('Shirt');
      // an old-shaped answer (no "current" fields) still works
      const plain = orderForPanel(asWebhookOrder({ ...node, currentTotalPriceSet: undefined, lineItems: { nodes: [{ id: 'gid://shopify/LineItem/1', title: 'Shirt', quantity: 3, originalUnitPriceSet: { shopMoney: { amount: '500.00' } } }] } }), true);
      expect(plain.total).toBe('1500.00');
      expect(plain.items[0].quantity).toBe(3);
    });

    it('discount code: one use, for this customer, with a limit; the code goes to the customer', async () => {
      const order = seedOrder(); // total 3000, customer 555
      const before = (await told()).length;
      const res = await post(order, 'discount', { percent: 10, days: 7 }).expect(201);
      expect(res.body.code).toMatch(/^SORRY-[0-9A-F]{6}$/);
      const discount = fake().of('discountCodeBasicCreate')[0].variables.discount;
      expect(discount).toMatchObject({ code: res.body.code, usageLimit: 1, appliesOncePerCustomer: true, context: { customers: { add: ['gid://shopify/Customer/555'] } }, customerGets: { value: { percentage: 0.1 }, items: { all: true } } });
      const days = (new Date(discount.endsAt).getTime() - new Date(discount.startsAt).getTime()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
      expect((await told()).slice(before).join(' ')).toContain(res.body.code);

      fake().reset();
      const amount = await post(order, 'discount', { amount: 250 }).expect(201);
      expect(fake().of('discountCodeBasicCreate')[0].variables.discount.customerGets.value).toEqual({ discountAmount: { amount: '250.00', appliesOnEachItem: false } });
      expect(amount.body.message).toContain('PKR 250.00 off');
      expect(fake().of('discountCodeBasicCreate')[0].variables.discount.endsAt).toBeTruthy(); // 14 days by default

      await post(order, 'discount', {}).expect(400); // neither
      await post(order, 'discount', { percent: 10, amount: 100 }).expect(400); // both
      await post(order, 'discount', { percent: 31 }).expect(400); // more than the limit
      await post(order, 'discount', { percent: 0 }).expect(400);
      await post(order, 'discount', { amount: 3000.01 }).expect(400); // more than the order
      await post(order, 'discount', { amount: -5 }).expect(400);
      await post(order, 'discount', { percent: 5, days: 0 }).expect(400);
      await post(order, 'discount', { percent: 5, days: 366 }).expect(400);

      const guest = seedOrder({ customer: null }); // checked out as a guest: no code (it could not be limited to one person)
      expect((await post(guest, 'discount', { percent: 5 }).expect(409)).body.message).toContain('guest checkout');

      fake().problems.discountCodeBasicCreate = 'Code must be unique';
      await post(order, 'discount', { percent: 5 }).expect(422);
      expect(await auditActions()).toContain('order.discount');
    });

    it('store credit: on the customer account, never more than the order, optional expiry', async () => {
      const order = seedOrder();
      const before = (await told()).length;
      await post(order, 'store-credit', { amount: 500 }).expect(201);
      expect(fake().of('storeCreditAccountCredit')[0].variables).toEqual({ id: 'gid://shopify/Customer/555', credit: { creditAmount: { amount: '500.00', currencyCode: 'PKR' } } });
      expect((await told()).slice(before).join(' ')).toContain('PKR 500.00 store credit');

      fake().reset();
      await post(order, 'store-credit', { amount: 100, days: 30 }).expect(201);
      const expires = new Date(fake().of('storeCreditAccountCredit')[0].variables.credit.expiresAt).getTime();
      expect(expires).toBeGreaterThan(Date.now() + 29 * 86_400_000);

      await post(order, 'store-credit', {}).expect(400);
      await post(order, 'store-credit', { amount: 0 }).expect(400);
      await post(order, 'store-credit', { amount: 3000.01 }).expect(400);
      await post(order, 'store-credit', { amount: 10, days: 1000 }).expect(400);
      const guest = seedOrder({ customer: null });
      expect((await post(guest, 'store-credit', { amount: 10 }).expect(409)).body.message).toContain('guest checkout');

      fake().problems.storeCreditAccountCredit = 'Store credit is not enabled';
      await post(order, 'store-credit', { amount: 10 }).expect(422);
      expect(await auditActions()).toContain('order.credit');
    });

    it('macros: saved only with sensible settings, then run on the last order in the order they are written', async () => {
      const bad: { type: string; value: string }[][] = [
        [{ type: 'shopify_note_last_order', value: '  ' }],
        [{ type: 'shopify_tag_last_order', value: ' , ' }],
        [{ type: 'shopify_hold_last_order', value: '{"reason":"NOPE"}' }],
        [{ type: 'shopify_hold_last_order', value: '' }],
        [{ type: 'shopify_return_last_order', value: '{"reason":"NOPE"}' }],
        [{ type: 'shopify_discount_last_order', value: '{}' }],
        [{ type: 'shopify_discount_last_order', value: '{"percent":50}' }],
        [{ type: 'shopify_credit_last_order', value: '' }],
        [{ type: 'shopify_credit_last_order', value: '{"amount":-3}' }],
      ];
      for (const actions of bad) await makeMacro(actions).expect(400);
      await makeMacro([{ type: 'shopify_tag_last_order', value: 'gift' }], agent).expect(403);
      await boss.post('/automations', { name: 'E2E tool rule', event: 'ticket_created', conditions: [], actions: [{ type: 'shopify_tag_last_order', value: 'x' }] }).expect(400);

      seedOrder(); // an older order
      const last = seedOrder(); // the newest: the macros work on this one
      const before = (await told()).length;
      const m1 = (await makeMacro([
        { type: 'shopify_note_last_order', value: 'E2E: gift wrap' },
        { type: 'shopify_tag_last_order', value: 'gift, urgent' },
        { type: 'shopify_hold_last_order', value: '{"reason":"INCORRECT_ADDRESS"}' },
        { type: 'send_message', value: 'E2E: we put your order on hold' },
      ]).expect(201)).body;
      await runMacro(m1.id).expect(200);
      expect(fake().orders.get(last).note).toContain('E2E: gift wrap');
      expect(fake().orders.get(last).tags).toEqual(['gift', 'urgent']);
      expect(fake().of('fulfillmentOrderHold')[0].variables.hold.reason).toBe('INCORRECT_ADDRESS');
      expect((await told()).pop()).toBe('E2E: we put your order on hold'); // the macro's own message comes last

      const m2 = (await makeMacro([{ type: 'shopify_release_last_order', value: '' }]).expect(201)).body;
      await runMacro(m2.id).expect(200);
      expect(fake().of('fulfillmentOrderReleaseHold')).toHaveLength(1);
      await runMacro(m2.id).expect(409); // already released
      expect((await told()).length).toBeGreaterThan(before);

      // a shipped last order: return everything, a discount and store credit
      const shippedLast = seedOrder(shipped);
      const m3 = (await makeMacro([
        { type: 'shopify_return_last_order', value: '{"reason":"SIZE_TOO_SMALL"}' },
        { type: 'shopify_discount_last_order', value: '{"percent":10,"days":14}' },
        { type: 'shopify_credit_last_order', value: '{"amount":200}' },
      ]).expect(201)).body;
      await runMacro(m3.id).expect(200);
      expect(fake().of('returnCreate')[0].variables.returnInput).toMatchObject({ orderId: `gid://shopify/Order/${shippedLast}`, returnLineItems: [{ returnReason: 'SIZE_TOO_SMALL', quantity: 2 }] });
      expect(fake().of('discountCodeBasicCreate')[0].variables.discount.customerGets.value).toEqual({ percentage: 0.1 });
      expect(fake().of('storeCreditAccountCredit')[0].variables.credit.creditAmount.amount).toBe('200.00');

      // Shopify says no (hold a shipped order): the macro stops, its message is not sent
      const m4 = (await makeMacro([{ type: 'shopify_hold_last_order', value: '{"reason":"OTHER"}' }, { type: 'send_message', value: 'E2E: this must not go out' }]).expect(201)).body;
      await runMacro(m4.id).expect(409);
      expect(await told()).not.toContain('E2E: this must not go out');

      fake().orders.clear();
      const m5 = (await makeMacro([{ type: 'shopify_tag_last_order', value: 'x' }]).expect(201)).body;
      expect((await runMacro(m5.id).expect(404)).body.message).toContain('No order');
      await agent.post(`/macros/${m1.id}/run`, { ticket_id: ticketId }).expect(403);
    });
  });

  // The AI tool "find_order": number + email, looked up live in Shopify
  describe('find_order (AI tool)', () => {
    const find = (order_number: string, email: string) =>
      http().post('/internal/ai/find-order').set('x-service-token', env.serviceToken).send({ store_id: storeId, order_number, email });

    beforeAll(() => {
      env.serviceToken = 'e2e-service-token';
    });
    beforeEach(() => connectShopify(ALL_SCOPES));

    it('returns the order as JSON, whatever format the number is written in', async () => {
      seedOrder({ id: 5001, email: 'buyer@example.com' });
      for (const typed of ['#5001', '5001', 'EU-5001', ' #5001 ']) {
        const res = await find(typed, 'Buyer@Example.com').expect(200);
        expect(res.body).toMatchObject({ found: true, order_number: '#5001', payment_status: 'PAID', delivery_status: 'UNFULFILLED', total: '3000.00', currency: 'PKR' });
        expect(res.body.items).toEqual([{ title: 'Blue Shirt', quantity: 2, price: '1500.00' }]);
        expect(res.body.ship_to).toEqual({ city: 'Lahore', province: 'Punjab', country: 'PK' });
      }
    });

    it('a wrong number or somebody else\'s email finds nothing (the same answer for both)', async () => {
      seedOrder({ id: 5001, email: 'buyer@example.com' });
      const wrongNumber = (await find('#5002', 'buyer@example.com').expect(200)).body;
      const wrongEmail = (await find('#5001', 'someone-else@example.com').expect(200)).body;
      expect(wrongNumber).toMatchObject({ found: false, message: expect.any(String) });
      expect({ found: wrongEmail.found, message: wrongEmail.message }).toEqual({ found: wrongNumber.found, message: wrongNumber.message }); // nothing tells which of the two was wrong
      expect((await find('#15001', 'buyer@example.com').expect(200)).body.found).toBe(false); // 15001 is not 5001
    });

    it('needs the service token, both fields, and Shopify connected', async () => {
      await http().post('/internal/ai/find-order').send({ store_id: storeId, order_number: '1', email: 'a@b.com' }).expect(401);
      await find('', 'a@b.com').expect(400);
      expect((await find('#5001', '').expect(200)).body).toMatchObject({ found: false, needs_email: true }); // no ticket, no email: ask for it
      const db = await adminDb();
      await db.query(`DELETE FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [storeId]);
      await db.end();
      await find('#5001', 'a@b.com').expect(400);
    });
  });
  // The customer's emails: the orders are looked up per email
  describe('customer emails', () => {
    const findFor = (order_number: string, email?: string) =>
      http().post('/internal/ai/find-order').set('x-service-token', env.serviceToken).send({ store_id: storeId, ticket_id: ticketId, order_number, ...(email ? { email } : {}) });
    const emails = () => app.get(ContactEmailsService);

    beforeAll(() => {
      env.serviceToken = 'e2e-service-token';
    });
    beforeEach(() => connectShopify(ALL_SCOPES));

    it('one email: it is used without asking; several and no default: ask which one; the answer is remembered', async () => {
      seedOrder({ id: 5001, email: 'e2e-shopper@example.com' });

      // Only the email the customer writes from: used at once
      const only = (await findFor('#5001').expect(200)).body;
      expect(only).toMatchObject({ found: true, email_source: 'only', email_used: 'e2e-shopper@example.com' });
      expect(only.ask_default).toBeUndefined();

      // A second email: now we must ask (numbers, the whole emails)
      await emails().add(storeId, contactId, 'second-mail@example.com');
      const ask = (await findFor('#5001').expect(200)).body;
      expect(ask).toMatchObject({ found: false, needs_email: true });
      expect(ask.emails).toEqual([{ n: 1, email: 'e2e-shopper@example.com', default: false }, { n: 2, email: 'second-mail@example.com', default: false }]);

      // The customer answers "1": found, and (once) the default is asked
      const first = (await findFor('#5001', '1').expect(200)).body;
      expect(first).toMatchObject({ found: true, email_source: 'message', ask_default: true });
      expect(first.emails).toHaveLength(2);
      expect((await findFor('#5001', '1').expect(200)).body.ask_default).toBeUndefined(); // asked once

      // The customer picks the second as default
      const post = (body: object) => http().post('/internal/ai/default-email').set('x-service-token', env.serviceToken).send({ store_id: storeId, ticket_id: ticketId, ...body });
      expect((await post({ choice: '9' }).expect(200)).body.ok).toBe(false);
      expect((await post({ choice: '2' }).expect(200)).body).toEqual({ ok: true, email: 'second-mail@example.com' });

      // No email given: the default is used. The order is under the other email, so: not found, and the other emails are offered
      const miss = (await findFor('#5001').expect(200)).body;
      expect(miss).toMatchObject({ found: false, email_source: 'default', email_used: 'second-mail@example.com' });
      expect(miss.other_emails).toEqual([{ n: 1, email: 'e2e-shopper@example.com', default: false }]);
    });

    it('an email the customer writes is saved (verified when Shopify has an order for it); at most 5 emails', async () => {
      seedOrder({ id: 5003, email: 'third-mail@example.com' });
      expect((await findFor('#5003', 'third-mail@example.com').expect(200)).body.found).toBe(true);
      const rows = await emails().list(storeId, contactId);
      expect(rows.find((r) => r.email === 'third-mail@example.com')).toMatchObject({ verified: true });

      // An email written in a chat message is saved by itself (any channel, with or without the AI)
      await app.get(InboundService).receive({ inboxId, tenantId: storeId }, { sourceId: 'e2e-order-customer', name: 'E2E Sam Shopper', text: 'my other mail is Chat-Mail@Example.com thanks' });
      for (let i = 0; i < 30 && !(await emails().list(storeId, contactId)).some((r) => r.email === 'chat-mail@example.com'); i++) await new Promise((r) => setTimeout(r, 100));
      expect((await emails().list(storeId, contactId)).some((r) => r.email === 'chat-mail@example.com')).toBe(true);

      await emails().add(storeId, contactId, 'five@example.com');
      expect(await emails().add(storeId, contactId, 'six@example.com')).toBeNull(); // 5 is the most
      expect(await emails().list(storeId, contactId)).toHaveLength(5);
    });

    it('the panel: one group per email, the chosen default first, an order under one email only', async () => {
      seedOrder({ id: 5001, email: 'e2e-shopper@example.com' });
      seedOrder({ id: 5003, email: 'third-mail@example.com' });
      const groups = (await boss.get(`/shopify/orders?contact_id=${contactId}`).expect(200)).body;
      expect(groups.map((g: any) => g.email)[0]).toBe('second-mail@example.com'); // the default the customer chose
      const byEmail = Object.fromEntries(groups.map((g: any) => [g.email, g.orders.map((o: any) => o.order_number)]));
      expect(byEmail['e2e-shopper@example.com']).toEqual(['#5001']);
      expect(byEmail['third-mail@example.com']).toEqual(['#5003']);
      expect(byEmail['second-mail@example.com']).toEqual([]);
    });
  });
  describe('fill the address from the chat', () => {
    let fakeAi: Server;
    let status = 200;
    const asked: any[] = [];
    const address = { first_name: 'Sam', last_name: 'Shopper', address1: 'House 45, Street 7, Model Town', address2: '', city: 'Lahore', province: 'PB', zip: '', country_code: 'PK', phone: '03001234567' };
    const savedUrl = env.aiServiceUrl;

    beforeAll(async () => {
      fakeAi = createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          asked.push({ url: req.url, token: req.headers['x-service-token'], body: JSON.parse(raw || '{}') });
          res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ found: true, address }));
        });
      });
      await new Promise<void>((resolve) => fakeAi.listen(0, '127.0.0.1', resolve));
      Object.assign(env, { aiServiceUrl: `http://127.0.0.1:${(fakeAi.address() as AddressInfo).port}` });
    });
    afterAll(async () => {
      Object.assign(env, { aiServiceUrl: savedUrl });
      await new Promise((resolve) => fakeAi.close(resolve));
    });

    it('sends only what the customer wrote, returns the address, and changes nothing in Shopify', async () => {
      await app.get(InboundService).receive({ inboxId, tenantId: storeId }, { sourceId: 'e2e-order-customer', name: 'E2E Sam Shopper', text: 'naya address: House 45, Street 7, Model Town, Lahore' });
      await boss.post(`/tickets/${ticketId}/messages`, { kind: 'note', content: 'E2E private note' }).expect(201);

      const res = (await boss.post('/shopify/address-from-chat', { ticket_id: ticketId }).expect(200)).body;
      expect(res).toEqual({ found: true, address });

      const sent = asked[asked.length - 1];
      expect(sent).toMatchObject({ url: '/v1/address', token: 'e2e-service-token' });
      expect(sent.body.messages[sent.body.messages.length - 1]).toBe('naya address: House 45, Street 7, Model Town, Lahore'); // newest last
      expect(sent.body.messages).not.toContain('E2E private note'); // notes and agent replies are not sent
      expect(sent.body.messages.length).toBeLessThanOrEqual(10);
      expect(fake().requests).toHaveLength(0); // Shopify heard nothing
    });

    it('only people who may change orders, only a ticket of this store; the AI being down is a clear message', async () => {
      await agent.post('/shopify/address-from-chat', { ticket_id: ticketId }).expect(403);
      await boss.post('/shopify/address-from-chat', { ticket_id: '00000000-0000-0000-0000-000000000000' }).expect(404);
      await boss.post('/shopify/address-from-chat', {}).expect(400);

      status = 500;
      const res = await boss.post('/shopify/address-from-chat', { ticket_id: ticketId }).expect(503);
      expect(res.body.message).toContain('Type the address by hand');
      status = 200;
    });
  });
});
