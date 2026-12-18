-- OmniDesk no longer keeps a copy of Shopify orders: the panel next to a ticket and the order actions
-- (cancel, refund, change address, duplicate) read the order from Shopify at the moment they need it.
DROP TABLE IF EXISTS shopify_orders;
