// The GraphQL we send to Shopify (Admin API). One text per job, so the service reads like a story.
// Checked against a real shop's schema (API 2026-10): the field and argument names below exist there.

export const CANCEL_ORDER = `
mutation orderCancel($orderId: ID!, $reason: OrderCancelReason!, $restock: Boolean!, $refundMethod: OrderCancelRefundMethodInput, $notifyCustomer: Boolean, $staffNote: String) {
  orderCancel(orderId: $orderId, reason: $reason, restock: $restock, refundMethod: $refundMethod, notifyCustomer: $notifyCustomer, staffNote: $staffNote) {
    job { id done }
    orderCancelUserErrors { field message code }
  }
}`;

// What can still be refunded, and the payments the money would go back to
export const SUGGESTED_REFUND = `
query suggestedRefund($id: ID!, $items: [RefundLineItemInput!], $shipping: Money) {
  order(id: $id) {
    id
    transactions(first: 20) { id kind status gateway amountSet { shopMoney { amount currencyCode } } }
    suggestedRefund(refundLineItems: $items, shippingAmount: $shipping) {
      amountSet { shopMoney { amount currencyCode } }
      maximumRefundableSet { shopMoney { amount currencyCode } }
      suggestedTransactions { gateway kind amountSet { shopMoney { amount currencyCode } } parentTransaction { id } }
    }
  }
}`;

// For putting a refunded item back in stock: how many units have not shipped yet, and the location each item ships from
export const RESTOCK_INFO = `
query restockInfo($id: ID!) {
  order(id: $id) {
    lineItems(first: 50) { nodes { id unfulfilledQuantity } }
    fulfillmentOrders(first: 20) { nodes { assignedLocation { location { id } } lineItems(first: 50) { nodes { lineItem { id } } } } }
  }
}`;

// Shopify (API 2026-04 and later) refuses a refund without an idempotency key: a retried request with the same key is not refunded twice
export const CREATE_REFUND = `
mutation refundCreate($input: RefundInput!, $idempotencyKey: String!) {
  refundCreate(input: $input) @idempotent(key: $idempotencyKey) {
    refund { id totalRefundedSet { shopMoney { amount currencyCode } } }
    userErrors { field message }
  }
}`;

export const UPDATE_ORDER = `
mutation orderUpdate($input: OrderInput!) {
  orderUpdate(input: $input) {
    order { id shippingAddress { address1 address2 city province zip countryCodeV2 phone firstName lastName } }
    userErrors { field message }
  }
}`;

export const CREATE_DRAFT = `
mutation draftOrderCreate($input: DraftOrderInput!) {
  draftOrderCreate(input: $input) {
    draftOrder { id }
    userErrors { field message }
  }
}`;

export const SEND_INVOICE = `
mutation draftOrderInvoiceSend($id: ID!, $email: EmailInput) {
  draftOrderInvoiceSend(id: $id, email: $email) {
    draftOrder { id }
    userErrors { field message }
  }
}`;

// paymentPending: false = the order is created already paid (no money is taken); true = it waits for payment
export const COMPLETE_DRAFT = `
mutation draftOrderComplete($id: ID!, $pending: Boolean) {
  draftOrderComplete(id: $id, paymentPending: $pending) {
    draftOrder { id order { id name legacyResourceId totalPriceSet { shopMoney { amount currencyCode } } } }
    userErrors { field message }
  }
}`;

export const FIND_PRODUCTS = `
query products($query: String) {
  products(first: 20, query: $query) {
    nodes { id title variants(first: 10) { nodes { id title sku price inventoryQuantity } } }
  }
}`;

// Orders, read live from Shopify (OmniDesk keeps no copy of them).
// The product variant of each line needs the read_products scope. Without that scope the second form is used (no variant).
const orderFields = (variant: string) => `
      legacyResourceId name email note tags createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus
      currencyCode totalPriceSet { shopMoney { amount currencyCode } } currentTotalPriceSet { shopMoney { amount currencyCode } }
      totalShippingPriceSet { shopMoney { amount } }
      customer { legacyResourceId email }
      shippingAddress { firstName lastName address1 address2 city province provinceCode zip countryCodeV2 phone }
      lineItems(first: 50) { nodes { id title quantity currentQuantity originalUnitPriceSet { shopMoney { amount } } ${variant} } }
      fulfillments { displayStatus deliveredAt updatedAt trackingInfo { number company } }`;
const manyOrders = (variant: string) => `query orders($query: String, $first: Int = 20) {
  orders(first: $first, query: $query, sortKey: CREATED_AT, reverse: true) {
    nodes {${orderFields(variant)}
    }
  }
}`;
const oneOrder = (variant: string) => `query order($id: ID!) {
  order(id: $id) {${orderFields(variant)}
  }
}`;
export const FIND_ORDERS = manyOrders('variant { legacyResourceId }');
export const FIND_ORDERS_NO_VARIANT = manyOrders('');
export const GET_ORDER = oneOrder('variant { legacyResourceId }');
export const GET_ORDER_NO_VARIANT = oneOrder('');

// ---------- The extra order tools (note / tags, hold, customer details, edit items, return, discount, store credit) ----------

// Fulfillment orders = what the warehouse ships. A hold stops one of them (needs write_merchant_managed_fulfillment_orders).
export const FULFILLMENT_ORDERS = `
query fulfillmentOrders($id: ID!) {
  order(id: $id) {
    fulfillmentOrders(first: 20) { nodes { id status supportedActions { action } fulfillmentHolds { id handle reason } } }
  }
}`;

export const HOLD_FULFILLMENT = `
mutation fulfillmentOrderHold($id: ID!, $hold: FulfillmentOrderHoldInput!) {
  fulfillmentOrderHold(id: $id, fulfillmentHold: $hold) {
    fulfillmentOrder { id status }
    userErrors { field message }
  }
}`;

export const RELEASE_FULFILLMENT = `
mutation fulfillmentOrderReleaseHold($id: ID!, $holdIds: [ID!]) {
  fulfillmentOrderReleaseHold(id: $id, holdIds: $holdIds) {
    fulfillmentOrder { id status }
    userErrors { field message }
  }
}`;

export const UPDATE_CUSTOMER = `
mutation customerUpdate($input: CustomerInput!) {
  customerUpdate(input: $input) {
    customer { id email phone }
    userErrors { field message }
  }
}`;

// Order editing: begin → change quantities / add variants → commit. The edit lives in a "calculated order" until it is committed.
const CALCULATED = `calculatedOrder { id totalPriceSet { shopMoney { amount currencyCode } } lineItems(first: 50) { nodes { id title quantity variant { id } } } }`;
export const EDIT_BEGIN = `
mutation orderEditBegin($id: ID!) {
  orderEditBegin(id: $id) { ${CALCULATED} userErrors { field message } }
}`;
export const EDIT_SET_QUANTITY = `
mutation orderEditSetQuantity($id: ID!, $lineItemId: ID!, $quantity: Int!, $restock: Boolean) {
  orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity, restock: $restock) { ${CALCULATED} userErrors { field message } }
}`;
export const EDIT_ADD_VARIANT = `
mutation orderEditAddVariant($id: ID!, $variantId: ID!, $quantity: Int!) {
  orderEditAddVariant(id: $id, variantId: $variantId, quantity: $quantity, allowDuplicates: true) { calculatedLineItem { id title quantity } ${CALCULATED} userErrors { field message } }
}`;
export const EDIT_COMMIT = `
mutation orderEditCommit($id: ID!, $notify: Boolean, $staffNote: String) {
  orderEditCommit(id: $id, notifyCustomer: $notify, staffNote: $staffNote) {
    order { id totalPriceSet { shopMoney { amount currencyCode } } }
    userErrors { field message }
  }
}`;

// What of an order can still be returned (only shipped items)
export const RETURNABLE = `
query returnable($orderId: ID!) {
  returnableFulfillments(orderId: $orderId, first: 20) {
    nodes { id returnableFulfillmentLineItems(first: 50) { nodes { quantity fulfillmentLineItem { id lineItem { id } } } } }
  }
}`;
export const CREATE_RETURN = `
mutation returnCreate($returnInput: ReturnInput!) {
  returnCreate(returnInput: $returnInput) {
    return { id name status }
    userErrors { field message }
  }
}`;

export const CREATE_DISCOUNT = `
mutation discountCodeBasicCreate($discount: DiscountCodeBasicInput!) {
  discountCodeBasicCreate(basicCodeDiscount: $discount) {
    codeDiscountNode { id }
    userErrors { field message }
  }
}`;

export const CREDIT_STORE_CREDIT = `
mutation storeCreditAccountCredit($id: ID!, $credit: StoreCreditAccountCreditInput!) {
  storeCreditAccountCredit(id: $id, creditInput: $credit) {
    storeCreditAccountTransaction { amount { amount currencyCode } }
    userErrors { field message }
  }
}`;
