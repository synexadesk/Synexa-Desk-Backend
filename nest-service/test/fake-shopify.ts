import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ShopifyRequest {
  operation: string; // "orderCancel", "refundCreate" …, or "oauth" for the token renewal
  query: string; // the GraphQL text that was sent
  variables: any;
  token: string | undefined;
}

/**
 * A pretend Shopify Admin API for the tests (GraphQL). It remembers every request and answers like Shopify does.
 * Change `fake.problems`, `fake.maxRefundable`, `fake.delayMs` or `fake.serverErrors` to make it say no, be slow or break.
 */
export async function startFakeShopify() {
  const requests: ShopifyRequest[] = [];
  let seq = 0;
  const money = (amount: string) => ({ shopMoney: { amount, currencyCode: 'PKR' } });
  const fake = {
    requests,
    problems: {} as Record<string, string>, // operation → a userError message
    maxRefundable: '500.00',
    delayMs: 0,
    serverErrors: 0, // the next N requests answer 500
    refreshWorks: true, // false: Shopify refuses to renew the token
    noProductsScope: false, // true: refuses the product variant of an order line (no read_products scope)
    oldToken: '', // a token this Shopify refuses (as it does for the old non-expiring kind)
    edits: new Map<string, any>(), // order id → the order edit in progress (not committed yet)
    fulfillmentOrders: new Map<string, any[]>(), // order id → what the warehouse ships (made when first asked)
    variantPrices: {} as Record<string, string>, // variant id → price (default 1500.00)
    orders: new Map<string, any>(), // the shop's orders, by Shopify order id (Shopify keeps them; OmniDesk does not)
    /** Puts an order in the shop (a GraphQL order node). Returns its id. */
    addOrder(values: Record<string, any> = {}): string {
      const id = String(values.id ?? 1000 + ++seq);
      fake.orders.set(id, {
        legacyResourceId: id, name: `#${id}`, email: 'e2e-shopper@example.com', createdAt: `2026-12-01T10:${String(seq % 60).padStart(2, '0')}:00Z`, cancelledAt: null,
        displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', currencyCode: 'PKR', totalPriceSet: money('3000.00'),
        totalShippingPriceSet: { shopMoney: { amount: '250.00' } }, customer: { legacyResourceId: '555', email: values.email ?? 'e2e-shopper@example.com' },
        shippingAddress: { firstName: 'Sam', lastName: 'Shopper', address1: 'Old Street 1', address2: null, city: 'Lahore', province: 'Punjab', provinceCode: 'PB', zip: '54000', countryCodeV2: 'PK', phone: null },
        lineItems: { nodes: [{ id: 'gid://shopify/LineItem/901', title: 'Blue Shirt', quantity: 2, originalUnitPriceSet: money('1500.00'), variant: { legacyResourceId: '11' } }] },
        fulfillments: [],
        ...values,
        id: undefined,
      });
      return id;
    },
    reset() {
      requests.length = 0;
      fake.problems = {};
      fake.maxRefundable = '500.00';
      fake.delayMs = 0;
      fake.serverErrors = 0;
      fake.refreshWorks = true;
      fake.noProductsScope = false;
      fake.oldToken = '';
      fake.edits.clear();
      fake.fulfillmentOrders.clear();
      fake.variantPrices = {};
    },
    of: (operation: string) => requests.filter((r) => r.operation === operation),
  };

  const orderNumber = { next: 2001 };

  // The order as it would be with the edit applied (what Shopify's orderEdit* mutations answer with)
  const fakeCalculated = (id: string) => {
    const edit = fake.edits.get(id);
    const total = edit.lines.reduce((sum: number, l: any) => sum + l.quantity * l.price, 0);
    return { id: `gid://shopify/CalculatedOrder/${id}`, totalPriceSet: money(total.toFixed(2)), lineItems: { nodes: edit.lines.filter((l: any) => !l.added).map(({ id: lineId, title, quantity, variant }: any) => ({ id: lineId, title, quantity, variant })) } };
  };

  const answer = (operation: string, variables: any) => {
    const problem = fake.problems[operation] ? [{ field: [], message: fake.problems[operation] }] : [];
    switch (operation) {
      case 'orderCancel': {
        const order = fake.orders.get(String(variables.orderId).split('/').pop()!);
        if (order && !problem.length) order.cancelledAt = '2026-12-12T10:00:00Z';
        return { orderCancel: { job: { id: 'gid://shopify/Job/1', done: false }, orderCancelUserErrors: problem } };
      }
      case 'suggestedRefund': {
        const paying = { gateway: 'bogus', kind: 'REFUND', amountSet: money('100.00'), parentTransaction: { id: 'gid://shopify/OrderTransaction/1' } };
        return {
          order: {
            id: variables.id,
            transactions: [{ id: 'gid://shopify/OrderTransaction/1', kind: 'SALE', status: 'SUCCESS', gateway: 'bogus', amountSet: money('500.00') }],
            suggestedRefund: { amountSet: money('100.00'), maximumRefundableSet: money(fake.maxRefundable), suggestedTransactions: [paying] },
          },
        };
      }
      case 'refundCreate':
        return { refundCreate: { refund: { id: 'gid://shopify/Refund/1', totalRefundedSet: money('100.00') }, userErrors: problem } };
      case 'orderUpdate': {
        const order = fake.orders.get(String(variables.input?.id).split('/').pop()!);
        const to = variables.input?.shippingAddress;
        if (order && !problem.length) {
          const { note, tags, email, phone } = variables.input ?? {};
          if (note !== undefined) order.note = note;
          if (tags !== undefined) order.tags = tags;
          if (email !== undefined) order.email = email;
          if (phone !== undefined) order.phone = phone;
        }
        if (order && to && !problem.length) order.shippingAddress = { ...order.shippingAddress, firstName: to.firstName, lastName: to.lastName, address1: to.address1, address2: to.address2, city: to.city, provinceCode: to.provinceCode, zip: to.zip, countryCodeV2: to.countryCode, phone: to.phone };
        return { orderUpdate: { order: { id: variables.input?.id }, userErrors: problem } };
      }
      case 'draftOrderCreate':
        return { draftOrderCreate: { draftOrder: { id: 'gid://shopify/DraftOrder/77' }, userErrors: problem } };
      case 'orderMarkAsPaid':
        return { orderMarkAsPaid: { order: { id: variables.input?.id }, userErrors: problem } };
      case 'draftOrderInvoiceSend':
        return { draftOrderInvoiceSend: { draftOrder: { id: variables.id }, userErrors: problem } };
      case 'draftOrderComplete': {
        const number = orderNumber.next++;
        if (!problem.length) fake.addOrder({ id: number, totalPriceSet: money('1500.00') }); // the new order is in the shop now
        return {
          draftOrderComplete: {
            draftOrder: { id: variables.id, order: { id: `gid://shopify/Order/${number}`, name: `#${number}`, legacyResourceId: String(number), totalPriceSet: money('1500.00') } },
            userErrors: problem,
          },
        };
      }
      case 'order':
        return { order: fake.orders.get(String(variables.id).split('/').pop()!) ?? null };
      case 'restockInfo': {
        // Units not shipped: all of them, unless the line says `unfulfilledQuantity` (0 = shipped). Every item ships from location 5.
        const order = fake.orders.get(String(variables.id).split('/').pop()!);
        if (!order) return { order: null };
        const lines = order.lineItems.nodes;
        return {
          order: {
            lineItems: { nodes: lines.map((l: any) => ({ id: l.id, unfulfilledQuantity: l.unfulfilledQuantity ?? l.quantity })) },
            fulfillmentOrders: { nodes: [{ assignedLocation: { location: { id: 'gid://shopify/Location/5' } }, lineItems: { nodes: lines.map((l: any) => ({ lineItem: { id: l.id } })) } }] },
          },
        };
      }
      case 'orders': {
        // The searches OmniDesk uses: email:"x" and name:1003
        const email = /email:"([^"]+)"/.exec(variables.query ?? '')?.[1]?.toLowerCase();
        const name = /name:(\S+)/.exec(variables.query ?? '')?.[1];
        const found = [...fake.orders.values()]
          .filter((o) => (email ? [o.email, o.customer?.email].some((e) => e?.toLowerCase() === email) : name ? o.name.replace(/\D/g, '') === name.replace(/\D/g, '') : true))
          .reverse(); // newest first
        return { orders: { nodes: found.slice(0, variables.first ?? 20) } };
      }
      // ----- the extra order tools -----
      case 'fulfillmentOrders': {
        const id = String(variables.id).split('/').pop()!;
        const order = fake.orders.get(id);
        if (!order) return { order: null };
        const shipped = (order.fulfillments ?? []).length > 0;
        if (!fake.fulfillmentOrders.has(id)) {
          fake.fulfillmentOrders.set(id, [{ id: `gid://shopify/FulfillmentOrder/${id}`, status: shipped ? 'CLOSED' : 'OPEN', supportedActions: shipped ? [] : [{ action: 'HOLD' }], fulfillmentHolds: [] }]);
        }
        return { order: { fulfillmentOrders: { nodes: fake.fulfillmentOrders.get(id) } } };
      }
      case 'fulfillmentOrderHold': {
        const f = [...fake.fulfillmentOrders.values()].flat().find((x) => x.id === variables.id);
        if (f && !problem.length) {
          f.status = 'ON_HOLD';
          f.supportedActions = [{ action: 'RELEASE_HOLD' }];
          f.fulfillmentHolds.push({ id: `gid://shopify/FulfillmentHold/${f.fulfillmentHolds.length + 1}`, handle: variables.hold.handle, reason: variables.hold.reason });
        }
        return { fulfillmentOrderHold: { fulfillmentOrder: { id: variables.id, status: f?.status }, userErrors: problem } };
      }
      case 'fulfillmentOrderReleaseHold': {
        const f = [...fake.fulfillmentOrders.values()].flat().find((x) => x.id === variables.id);
        if (f && !problem.length) {
          f.fulfillmentHolds = f.fulfillmentHolds.filter((h: any) => !(variables.holdIds ?? []).includes(h.id));
          if (!f.fulfillmentHolds.length) {
            f.status = 'OPEN';
            f.supportedActions = [{ action: 'HOLD' }];
          }
        }
        return { fulfillmentOrderReleaseHold: { fulfillmentOrder: { id: variables.id, status: f?.status }, userErrors: problem } };
      }
      case 'customerUpdate':
        return { customerUpdate: { customer: { id: variables.input?.id, email: variables.input?.email, phone: variables.input?.phone }, userErrors: problem } };
      case 'orderEditBegin': {
        const id = String(variables.id).split('/').pop()!;
        const order = fake.orders.get(id);
        if (!order) return { orderEditBegin: { calculatedOrder: null, userErrors: [{ field: ['id'], message: 'Order not found' }] } };
        const lines = order.lineItems.nodes.map((l: any) => ({ id: `gid://shopify/CalculatedLineItem/${String(l.id).split('/').pop()}`, title: l.title, quantity: l.currentQuantity ?? l.quantity, price: Number(l.originalUnitPriceSet.shopMoney.amount), variant: l.variant ? { id: `gid://shopify/ProductVariant/${l.variant.legacyResourceId}` } : null }));
        fake.edits.set(id, { order, lines });
        return { orderEditBegin: { calculatedOrder: fakeCalculated(id), userErrors: problem } };
      }
      case 'orderEditSetQuantity': {
        const id = String(variables.id).split('/').pop()!;
        const line = fake.edits.get(id)?.lines.find((l: any) => l.id === variables.lineItemId);
        if (line && !problem.length) line.quantity = variables.quantity;
        return { orderEditSetQuantity: { calculatedOrder: fakeCalculated(id), userErrors: line ? problem : [{ field: ['lineItemId'], message: 'Line item not found' }] } };
      }
      case 'orderEditAddVariant': {
        const id = String(variables.id).split('/').pop()!;
        const edit = fake.edits.get(id);
        const variant = String(variables.variantId).split('/').pop()!;
        const added = { id: `gid://shopify/CalculatedLineItem/n${id}${edit?.lines.length}`, title: `Variant ${variant}`, quantity: variables.quantity, price: Number(fake.variantPrices[variant] ?? '1500.00'), variant: { id: variables.variantId }, added: true };
        if (edit && !problem.length) edit.lines.push(added);
        return { orderEditAddVariant: { calculatedLineItem: problem.length ? null : { id: added.id, title: added.title, quantity: added.quantity }, calculatedOrder: fakeCalculated(id), userErrors: problem } };
      }
      case 'orderEditCommit': {
        const id = String(variables.id).split('/').pop()!;
        const edit = fake.edits.get(id);
        if (edit && !problem.length) {
          const kept = edit.lines.filter((l: any) => l.quantity > 0);
          edit.order.lineItems = { nodes: kept.map((l: any, i: number) => ({ id: `gid://shopify/LineItem/${900 + i}`, title: l.title, quantity: l.quantity, originalUnitPriceSet: money(l.price.toFixed(2)), variant: l.variant ? { legacyResourceId: String(l.variant.id).split('/').pop() } : null })) };
          edit.order.totalPriceSet = money(kept.reduce((sum: number, l: any) => sum + l.quantity * l.price, 0).toFixed(2));
          fake.edits.delete(id);
        }
        return { orderEditCommit: { order: { id: variables.id, totalPriceSet: edit?.order.totalPriceSet }, userErrors: problem } };
      }
      case 'returnable': {
        const order = fake.orders.get(String(variables.orderId).split('/').pop()!);
        const shipped = (order?.fulfillments ?? []).length > 0;
        const nodes = shipped ? [{ id: 'gid://shopify/ReturnableFulfillment/1', returnableFulfillmentLineItems: { nodes: order.lineItems.nodes.map((l: any) => ({ quantity: l.quantity, fulfillmentLineItem: { id: `gid://shopify/FulfillmentLineItem/${String(l.id).split('/').pop()}`, lineItem: { id: l.id } } })) } }] : [];
        return { returnableFulfillments: { nodes } };
      }
      case 'returnCreate':
        return { returnCreate: { return: problem.length ? null : { id: 'gid://shopify/Return/1', name: '#1003-R1', status: 'OPEN' }, userErrors: problem } };
      case 'discountCodeBasicCreate':
        return { discountCodeBasicCreate: { codeDiscountNode: problem.length ? null : { id: 'gid://shopify/DiscountCodeNode/1' }, userErrors: problem } };
      case 'storeCreditAccountCredit':
        return { storeCreditAccountCredit: { storeCreditAccountTransaction: problem.length ? null : { amount: variables.credit.creditAmount }, userErrors: problem } };
      case 'products':
        return { products: { nodes: [{ id: 'gid://shopify/Product/1', title: 'Blue Shirt', variants: { nodes: [{ id: 'gid://shopify/ProductVariant/11', title: 'M', sku: 'BS-M', price: '1500.00' }] } }] } };
      default:
        return null;
    }
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      // Renewing the token (refresh token grant)
      if (req.url === '/admin/oauth/access_token') {
        requests.push({ operation: 'oauth', query: '', variables: body, token: undefined });
        if (!fake.refreshWorks || body.refresh_token !== 'e2e-refresh-1') {
          res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_request', error_description: 'This request requires an active refresh_token' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'e2e-renewed-token', refresh_token: 'e2e-refresh-2', expires_in: 3600, refresh_token_expires_in: 7776000 }));
        return;
      }
      const operation = /^\s*(?:mutation|query)\s+(\w+)/.exec(body.query ?? '')?.[1] ?? 'unknown';
      requests.push({ operation, query: body.query ?? '', variables: body.variables, token: req.headers['x-shopify-access-token'] as string | undefined });
      // Like Shopify since API 2026-04: a refund must carry an idempotency key
      if (operation === 'refundCreate' && !/@idempotent\(key:/.test(body.query ?? '')) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ errors: [{ message: 'The @idempotent directive is required for this mutation but was not provided.' }] }));
        return;
      }
      if (fake.delayMs) await new Promise((resolve) => setTimeout(resolve, fake.delayMs));
      if (fake.oldToken && req.headers['x-shopify-access-token'] === fake.oldToken) {
        res.writeHead(403, { 'content-type': 'text/plain' }).end('[API] Non-expiring access tokens are no longer accepted for the Admin API.');
        return;
      }
      if (fake.serverErrors > 0) {
        fake.serverErrors--;
        res.writeHead(500).end('{}');
        return;
      }
      if (fake.noProductsScope && /variant \{/.test(body.query ?? '')) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ errors: [{ message: 'Access denied for variant field. Required access: `read_products` access scope.' }] }));
        return;
      }
      const data = answer(operation, body.variables);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data ? { data } : { errors: [{ message: `Unknown operation ${operation}` }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return { fake, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
