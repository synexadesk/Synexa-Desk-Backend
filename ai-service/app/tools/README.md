# Tools (what the AI can call)

The AI (FastAPI) fills the tool arguments from the customer's message; the tool only calls Nest (`/internal/ai/*`). Nest holds the Shopify token and talks to Shopify. The store id comes from the run context, never from the model.

| Tool | Arguments | What it does |
|---|---|---|
| `search_knowledge` | query | Looks in the store's knowledge base |
| `find_order` | `order_number`, `email` (optional) | Finds the order live in Shopify (Nest → Shopify) and returns JSON |
| `get_contact_details` | none | The current customer's contact details |
| `add_ticket_label` | `label` | Adds a label to the ticket |
| `handoff_to_human` | `reason` | Hands the chat to a person |

## `find_order`

Flow: AI tool → Nest `POST /internal/ai/find-order` → Shopify (GraphQL). Code: `omnidesk_tools.py` (this folder), `nest-service/src/modules/shopify/shopify-actions.service.ts` (`findOrder`) and `order-lookup.ts`.

The AI uses it every time the talk is about finding or checking an order and the customer has given the order number (again when they give a new one or a new email).

Which email is used (Nest decides, `internal-ai.service.ts` → `findOrder`):
1. the email the customer gave for this order (an address, or the number 1, 2 … of one of their saved emails);
2. else the default email the customer chose;
3. else their only email (the one they write from);
4. else (several emails, no default) the tool says `needs_email` with a numbered, masked list and the AI asks which one.

Every email a customer writes in a chat is saved on the customer (`contact_emails`, at most 5; verified when Shopify has an order for it). When an order is found and the customer has 2+ emails and no default, the tool answers `ask_default: true` and the AI service adds the question "which one should I use by default?"; the customer's number answer is saved without the LLM (`/internal/ai/default-email`). If the order is not found with the default email, the result has `other_emails` so the AI can offer them.

What the JSON gives: `order_number`, `placed_at`, `cancelled_at`, `payment_status`, `delivery_status`, `total`, `currency`, `items`, `ship_to` (city, province, country only), `shipments` (`status`, `delivered_at`, `tracking_number`, `carrier`). Nothing found (wrong number or wrong email, the same answer for both): `{ "found": false, "message": "..." }`.

| Job | Data in the JSON | How sure |
|---|---|---|
| Order status ("where is my order?") | `payment_status`, `delivery_status` | Sure |
| Tracking | `tracking_number`, `carrier` | Only when the store put tracking in Shopify; else `null` |
| Delivered? | `shipments[].status`, `delivered_at` | Half: Shopify fills `deliveredAt` only when the carrier or an app sends delivery updates; else only "FULFILLED" |
| What was in the order / total | `items`, `total` | Sure |
| Return / refund eligibility | `placed_at`, `delivery_status` | Data only. The tool does not decide; the AI applies the return policy (e.g. 7 days) from the knowledge base |

## `find_order` limitations

- **Live in Shopify, not our copy.** Needs Shopify connected with `read_orders` (or `write_orders`); otherwise the call fails with "Connect Shopify first".
- **Number and email must match the same order.** The email is checked against the order email or the customer's email. Without a ticket (Playground without a test customer) the email is required.
- **Order number format is free.** `#1003`, `1003`, `EU-1003` all work (prefix can be anything); `1003` never matches `#11003`.
- **Search window.** It searches by number first, then the newest 20 orders of that email. An older order that has a prefix we do not know may be missed.
- **Read only.** It changes nothing in Shopify. Synexa Desk keeps no copy of orders, so the order panel next to a ticket is also read live from Shopify.
- **No order id yet.** The JSON has no Shopify order id, so cancel/refund tools cannot use it until `order_id` is added.
- **No address detail.** `ship_to` has no street, name, phone or email (kept away from the AI on purpose).
- **Tracking and delivery depend on the store's data** (see the table).
- **Not tested on the real store yet.** Tested against a pretend Shopify; the `name:` search is not verified on the real Shopify (the email search is).
- **Shopify slow or down:** one retry, then an error; the AI then says a teammate can check.

## Files in this folder

- `omnidesk_tools.py`: `find_order`, `get_contact_details`, `add_ticket_label`, `handoff_to_human`
- `knowledge_tool.py`: `search_knowledge`
- `store_tools.py`: tools a store adds itself (Settings)
- `nest_client.py`: the HTTP client that calls Nest (`/internal/ai/*`)
- `guard.py`: runs a tool with a timeout and records the result

Adding a tool: write it here, add the Nest endpoint it calls, and add its row and limitations to this file.
