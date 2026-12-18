// Helpers for "find an order by its number + the customer's email" (used by the AI tool find_order).

/** "#1003", "1003", "EU-1003 " → "1003", "eu1003": only letters and digits, lower case. The shop's prefix (#, EU-, …) can be anything. */
const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Is `typed` (what the customer wrote) the order called `name` in Shopify?
 * "1003" matches "#1003" and "EU-1003", but never "#11003" (what is before the typed part may not be a digit).
 */
export function sameOrderNumber(typed: string, name: string): boolean {
  const a = clean(typed);
  const b = clean(name);
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.endsWith(short) && !/\d/.test(long[long.length - short.length - 1]);
}

export const sameEmail = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** The JSON the AI gets (only what is needed to answer: no card, no full street address) */
export function orderForAi(order: any) {
  const lines = order.lineItems?.nodes ?? [];
  const shipping = order.shippingAddress;
  return {
    found: true,
    order_number: order.name,
    placed_at: order.createdAt,
    cancelled_at: order.cancelledAt ?? null,
    payment_status: order.displayFinancialStatus, // PAID, PENDING, REFUNDED …
    delivery_status: order.displayFulfillmentStatus, // UNFULFILLED, FULFILLED …
    total: order.totalPriceSet?.shopMoney?.amount,
    currency: order.currencyCode,
    items: lines.map((l: any) => ({ title: l.title, quantity: l.quantity, price: l.originalUnitPriceSet?.shopMoney?.amount })),
    ship_to: shipping ? { city: shipping.city, province: shipping.province, country: shipping.countryCodeV2 } : null,
    shipments: (order.fulfillments ?? []).map((f: any) => ({
      status: f.displayStatus,
      delivered_at: f.deliveredAt ?? null,
      tracking_number: f.trackingInfo?.[0]?.number ?? null,
      carrier: f.trackingInfo?.[0]?.company ?? null,
    })),
  };
}

/** One answer for "no such order" and "wrong email", so nobody can guess other people's orders */
export const ORDER_NOT_FOUND = { found: false, message: 'No order matches this order number and email.' };
