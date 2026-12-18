// An order read live from Shopify, in the shapes the rest of the code needs. OmniDesk keeps no copy of orders.

/** An order from the GraphQL API → the shape of Shopify's order webhooks (the shape the panel and the actions work with) */
export const asWebhookOrder = (order: any) => ({
  id: Number(order.legacyResourceId),
  name: order.name,
  email: order.email,
  note: order.note ?? null, // the order's note (a text for the team)
  tags: (order.tags ?? []) as string[],
  created_at: order.createdAt,
  cancelled_at: order.cancelledAt,
  currency: order.totalPriceSet?.shopMoney?.currencyCode ?? order.currencyCode,
  total_price: order.currentTotalPriceSet?.shopMoney?.amount ?? order.totalPriceSet?.shopMoney?.amount, // what it is now (after edits and refunds)
  financial_status: String(order.displayFinancialStatus ?? '').toLowerCase(), // PARTIALLY_PAID → partially_paid
  fulfillment_status: order.displayFulfillmentStatus === 'FULFILLED' ? 'fulfilled' : null,
  customer: order.customer ? { id: Number(order.customer.legacyResourceId), email: order.customer.email } : undefined,
  total_shipping_price_set: { shop_money: { amount: order.totalShippingPriceSet?.shopMoney?.amount ?? '0' } },
  shipping_address: order.shippingAddress
    ? { first_name: order.shippingAddress.firstName, last_name: order.shippingAddress.lastName, address1: order.shippingAddress.address1, address2: order.shippingAddress.address2, city: order.shippingAddress.city, province: order.shippingAddress.province, province_code: order.shippingAddress.provinceCode, zip: order.shippingAddress.zip, country_code: order.shippingAddress.countryCodeV2, phone: order.shippingAddress.phone }
    : null,
  line_items: (order.lineItems?.nodes ?? [])
    .filter((line: any) => (line.currentQuantity ?? line.quantity) > 0) // a line taken out by an edit or fully refunded is gone
    .map((line: any) => ({
    id: Number(String(line.id).split('/').pop()),
    title: line.title,
    quantity: line.currentQuantity ?? line.quantity,
    price: line.originalUnitPriceSet?.shopMoney?.amount,
    variant_id: line.variant ? Number(line.variant.legacyResourceId) : null,
  })),
  fulfillments: (order.fulfillments ?? []).map((f: any) => ({
    shipment_status: f.displayStatus === 'DELIVERED' ? 'delivered' : undefined,
    tracking_number: f.trackingInfo?.[0]?.number,
    tracking_company: f.trackingInfo?.[0]?.company,
    updated_at: f.deliveredAt ?? f.updatedAt,
  })),
});
export type ShopOrder = ReturnType<typeof asWebhookOrder>;

export type OrderStatus = 'processing' | 'shipped' | 'delivered' | 'cancelled';

export function orderStatus(order: ShopOrder): OrderStatus {
  const fulfillment = order.fulfillments?.[0];
  if (order.cancelled_at) return 'cancelled';
  if (fulfillment?.shipment_status === 'delivered') return 'delivered';
  if (order.fulfillment_status === 'fulfilled' || fulfillment) return 'shipped';
  return 'processing';
}

// Paid through a gateway (so Shopify can send money back). Cash on delivery and unpaid orders are not.
export const paidOnline = (order: ShopOrder) => ['paid', 'partially_paid', 'partially_refunded', 'refunded'].includes(order.financial_status);

export const shippingAmount = (order: ShopOrder) => Number(order.total_shipping_price_set?.shop_money?.amount ?? 0);

/** What the panel next to a ticket shows for one order (its id is Shopify's order id) */
export function orderForPanel(order: ShopOrder, canChange: boolean) {
  const fulfillment = order.fulfillments?.[0];
  const status = orderStatus(order);
  return {
    id: String(order.id),
    order_number: order.name,
    title: (order.line_items ?? []).map((item: any) => (item.quantity > 1 ? `${item.title} ×${item.quantity}` : item.title)).join(', ').slice(0, 200),
    total: String(order.total_price ?? '0'),
    currency: order.currency ?? '',
    status,
    tracking_number: fulfillment?.tracking_number ?? null,
    tracking_company: fulfillment?.tracking_company ?? null,
    delivered_at: status === 'delivered' ? (fulfillment?.updated_at ?? null) : null,
    ordered_at: order.created_at,
    can_change: canChange, // the panel shows the action buttons only to people who may change orders
    paid_online: paidOnline(order),
    shipping_amount: shippingAmount(order),
    shipping_address: order.shipping_address ?? null,
    tags: order.tags ?? [],
    note: order.note ?? null,
    items: (order.line_items ?? []).map((i: any) => ({ id: String(i.id), variant_id: i.variant_id ? String(i.variant_id) : null, title: i.title, quantity: i.quantity, price: i.price })),
  };
}
