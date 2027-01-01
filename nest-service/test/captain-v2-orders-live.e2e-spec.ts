import { INestApplication } from '@nestjs/common';
import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decryptSecrets, encryptSecrets } from '../src/common/security';
import { env } from '../src/config/env';
import { CaptainService } from '../src/modules/captain/captain.service';
import { InboundService } from '../src/modules/channels/inbound.service';
import { shopifyGraphql, ShopifyConnection } from '../src/modules/shopify/shopify-client';
import { FAKE_PROVIDER_URL, startFakeProvider } from './fake-provider';
import { ABC, adminDb, api, cleanUp, login, startApp } from './helpers';

// LIVE test of the v2 ORDER lane: the real AI service and model, the demo assistant and the demo store's real Shopify DEV store.
// It makes fresh test orders on the dev store (email e2e-orders-...@example.com), asks to cancel / refund them in a chat,
// and approves the cards, so Shopify really cancels / refunds them. Never run it against a real store.
// Skipped unless LIVE_AI=1. Run:  LIVE_AI=1 npx jest --config ./test/jest-e2e.json --runInBand --forceExit captain-v2-orders-live
const live = process.env.LIVE_AI === '1' ? describe : describe.skip;
const DEMO_ASSISTANT = 'd1000000-0000-0000-0000-000000000001';

live('Captain v2 LIVE order lane (real model, Shopify dev store)', () => {
  let app: INestApplication;
  let fakeProvider: Awaited<ReturnType<typeof startFakeProvider>>;
  let inbound: InboundService;
  let captain: CaptainService;
  let alex: string;
  let inboxId: string;
  let shop: ShopifyConnection;
  let seq = 0;
  const stamp = Date.now().toString(36);
  const prev = { url: env.aiServiceUrl, token: env.serviceToken, pipeline: env.captainPipeline, wait: env.captainWaitMs, shopifyUrl: env.shopifyApiUrl };
  jest.setTimeout(300_000);

  const send = (sourceId: string, text: string) =>
    inbound.receive({ inboxId, tenantId: ABC }, { externalId: `e2e-v2-orders-${stamp}-${++seq}`, sourceId, name: 'E2E Orders Customer', text });
  const query = async (sql: string, args: unknown[] = []) => {
    const db = await adminDb();
    try {
      return (await db.query(sql, args)).rows;
    } finally {
      await db.end();
    }
  };
  const lastRun = async (ticketId: string) =>
    (await query(`SELECT outcome, trace FROM captain_runs WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1`, [ticketId]))[0];
  const replies = async (ticketId: string) => {
    const body = (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body;
    return (Array.isArray(body) ? body : body.data ?? []).filter((m: any) => m.kind === 'outgoing' || m.kind === 'ai_draft').map((m: any) => m.content as string);
  };
  const proposals = (ticketId: string) => query(`SELECT id, action, status FROM ai_action_proposals WHERE ticket_id = $1 ORDER BY created_at`, [ticketId]);
  const report = async (label: string, ticketId: string) => {
    const run = await lastRun(ticketId);
    const texts = await replies(ticketId);
    console.log(`[${label}] outcome=${run?.outcome} reason=${run?.trace?.decide?.reason} order=${JSON.stringify(run?.trace?.order ?? {}).slice(0, 300)}\n  → ${texts[texts.length - 1]}\n  cards ${JSON.stringify(await proposals(ticketId))}`);
    return { run, texts };
  };

  // A paid, unshipped order placed now on the dev store
  const newOrder = async (email: string) => {
    const created = await shopifyGraphql(shop, `mutation($input: DraftOrderInput!) { draftOrderCreate(input: $input) { draftOrder { id } userErrors { message } } }`, {
      input: { email, note: 'E2E live order-lane test', lineItems: [{ title: 'E2E Live Kurta', originalUnitPrice: '500.00', quantity: 1, requiresShipping: true }] },
    });
    const draftId = created.draftOrderCreate.draftOrder.id;
    const done = await shopifyGraphql(shop, `mutation($id: ID!) { draftOrderComplete(id: $id) { draftOrder { order { name } } userErrors { message } } }`, { id: draftId });
    return done.draftOrderComplete.draftOrder.order.name as string;
  };
  const orderState = async (name: string) =>
    (await shopifyGraphql(shop, `query($q: String!) { orders(first: 1, query: $q) { nodes { name cancelledAt displayFinancialStatus } } }`, { q: `name:${name.replace('#', '')}` })).orders.nodes[0];
  // Shopify cancels in the background: the order shows cancelledAt a few seconds after the call
  const waitForCancel = async (name: string) => {
    for (let i = 0; i < 10; i++) {
      const state = await orderState(name);
      if (state?.cancelledAt) return state;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return orderState(name);
  };

  beforeAll(async () => {
    const real = parse(readFileSync(join(__dirname, '..', '.env')));
    fakeProvider = await startFakeProvider();
    Object.assign(env, { aiServiceUrl: (real.AI_SERVICE_URL || 'http://localhost:8001').replace(/\/$/, ''), serviceToken: real.SERVICE_TOKEN, captainPipeline: 'v2', captainWaitMs: 1500, shopifyApiUrl: '' });
    app = await startApp();
    inbound = app.get(InboundService);
    captain = app.get(CaptainService);
    alex = await login(app, 'alex@abcfashion.pk');
    const row = (await query(`SELECT settings, credentials_encrypted FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [ABC]))[0];
    shop = { shop: row.settings.shop, token: decryptSecrets<{ access_token: string }>(row.credentials_encrypted).access_token };
    inboxId = (
      await query(
        `INSERT INTO inboxes (tenant_id, name, channel_type, assistant_id, connection_status, channel_key, config, secrets_encrypted, auto_assign)
         VALUES ($1, 'E2E V2 Orders Live Inbox', 'api', $2, 'connected', $3, $4::jsonb, $5, true) RETURNING id`,
        [ABC, DEMO_ASSISTANT, `e2e-v2-orders-${stamp}`, JSON.stringify({ webhookUrl: `${FAKE_PROVIDER_URL}/my-app/hook` }), encryptSecrets({ api_key: 'e2e-api' })],
      )
    )[0].id;
  });

  afterAll(async () => {
    Object.assign(env, { aiServiceUrl: prev.url, serviceToken: prev.token, captainPipeline: prev.pipeline, captainWaitMs: prev.wait, shopifyApiUrl: prev.shopifyUrl });
    await app.close();
    await fakeProvider.close();
    await cleanUp();
  });

  it('cancel a fresh order: the store scenario offers SAVE10 first, then a card; approving it cancels the order in Shopify', async () => {
    const email = `e2e-orders-cancel-${stamp}@example.com`;
    const name = await newOrder(email);
    const { ticket } = (await send('e2e-orders-a', `Please cancel my order ${name}, my email is ${email}`)) as any;
    await captain.whenIdle();
    const first = await report('cancel 1', ticket.id);
    expect(first.run.outcome).not.toBe('error');

    await send('e2e-orders-a', 'No thanks, I do not want the discount. Please just cancel it.');
    await captain.whenIdle();
    await report('cancel 2', ticket.id);
    const cards = await proposals(ticket.id);
    const card = cards.find((c: any) => c.action === 'cancel_order' && c.status === 'waiting');
    expect(card).toBeDefined();

    await api(app, alex).post(`/captain/proposals/${card.id}/approve`, {}).expect(201);
    const state = await waitForCancel(name);
    console.log('  shopify after approve:', JSON.stringify(state));
    expect(state.cancelledAt).toBeTruthy();
  });

  it('cancel an order placed days ago: the policy (24 hours) says no, no card', async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const old = (await shopifyGraphql(shop, `query($q: String!) { orders(first: 30, reverse: true, query: $q) { nodes { name email cancelledAt } } }`, { q: `financial_status:paid fulfillment_status:unshipped created_at:<${twoDaysAgo}` })).orders.nodes.find((o: any) => !o.cancelledAt && /@example\.com$/.test(o.email ?? '')); // only test orders
    expect(old).toBeDefined();
    const { ticket } = (await send('e2e-orders-b', `cancel my order ${old.name} please, email ${old.email}`)) as any;
    await captain.whenIdle();
    const { run, texts } = await report('cancel old', ticket.id);
    expect(run.outcome).not.toBe('error');
    expect(run.trace?.order?.policy?.verdict).toBe('not_allowed'); // the 24-hour policy wins over the "offer SAVE10 first" scenario
    expect(texts[texts.length - 1]).not.toMatch(/SAVE10/);
    expect((await proposals(ticket.id)).filter((c: any) => c.action === 'cancel_order')).toHaveLength(0);
  });

  it('an order that is already cancelled: the default rule answers, no card', async () => {
    const done = (await shopifyGraphql(shop, `{ orders(first: 30, reverse: true, query: "status:cancelled") { nodes { name email } } }`)).orders.nodes.find((o: any) => /@example\.com$/.test(o.email ?? ''));
    expect(done).toBeDefined();
    const { ticket } = (await send('e2e-orders-c', `I want to cancel order ${done.name}, email ${done.email}`)) as any;
    await captain.whenIdle();
    const { run } = await report('already cancelled', ticket.id);
    expect(run.trace?.order?.rule).toBe('already_cancelled');
    expect(await proposals(ticket.id)).toHaveLength(0);
  });

  it('money back for an order that has not shipped: handled as a cancellation, and the approved card cancels it with a full refund', async () => {
    const email = `e2e-orders-refund-${stamp}@example.com`;
    const name = await newOrder(email);
    const { ticket } = (await send('e2e-orders-d', `I want my money back for order ${name}. Email: ${email}`)) as any;
    await captain.whenIdle();
    const first = await report('refund unshipped', ticket.id);
    expect(first.run.outcome).not.toBe('error');
    const waitingCancel = async () => (await proposals(ticket.id)).find((c: any) => c.action === 'cancel_order' && c.status === 'waiting');
    let card = await waitingCancel();
    if (!card && first.run.trace?.order?.policy?.verdict === 'hold') {
      // the store's cancel scenario offers SAVE10 first; the customer says no
      await send('e2e-orders-d', 'No thanks, I just want my money back.');
      await captain.whenIdle();
      await report('refund unshipped 2', ticket.id);
      card = await waitingCancel();
    }
    expect(card).toBeDefined();
    expect((await proposals(ticket.id)).some((c: any) => c.action === 'refund_order')).toBe(false);
    await api(app, alex).post(`/captain/proposals/${card.id}/approve`, {}).expect(201);
    const state = await waitForCancel(name);
    console.log('  shopify after approve:', JSON.stringify(state));
    expect(state.cancelledAt).toBeTruthy();
    expect(state.displayFinancialStatus).toBe('REFUNDED');
  });
});
