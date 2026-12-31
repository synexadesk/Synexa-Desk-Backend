import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { hmac } from '../src/common/security';
import { FAKE_PROVIDER_URL, startFakeProvider } from './fake-provider';
import { adminDb, api, cleanUp, login, startApp } from './helpers';

// Part H (1): LINE, the API channel, greeting / away messages, and app keys from Super Admin → Settings
describe('Channel extras', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string; // also a Super Admin
  let apiInbox: { id: string; key: string; apiKey: string };
  const http = () => request(app.getHttpServer());
  const LINE_BOT = 'Ue2e0000000000000000000000000line';
  const messagesOf = async (ticketId: string) => (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body as any[];
  const fromApp = (body: object, key = apiInbox.apiKey) => http().post(`/webhooks/api/${apiInbox.key}`).set('x-api-key', key).send(body);

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });
  afterAll(async () => {
    const db = await adminDb();
    await db.query(`DELETE FROM platform_settings WHERE key IN ('FB_VERIFY_TOKEN', 'FB_APP_SECRET')`);
    await db.end();
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('LINE: connect, a signed webhook becomes a ticket, the reply is pushed to LINE', async () => {
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E LINE', channel_type: 'line' }).expect(201)).body;
    await api(app, alex).post(`/inboxes/${inbox.id}/connect`, { credentials: { channel_secret: 'e2e-line-secret', channel_access_token: 'bad-token' } }).expect(400);
    const connected = (await api(app, alex).post(`/inboxes/${inbox.id}/connect`, { credentials: { channel_secret: 'e2e-line-secret', channel_access_token: 'good-token' } }).expect(200)).body;
    expect(connected.inbox).toMatchObject({ channel_key: LINE_BOT, config: { account: 'E2E LINE Shop' } });
    expect(connected.webhook_url).toMatch(/\/webhooks\/line$/);

    const body = JSON.stringify({ destination: LINE_BOT, events: [{ type: 'message', source: { userId: 'Ue2ecustomer1' }, message: { type: 'text', id: 'e2e-line-m1', text: 'E2E LINE hello' } }] });
    const send = (signature: string) => http().post('/webhooks/line').set('content-type', 'application/json').set('x-line-signature', signature).send(body);
    await send('wrong').expect(401);
    await send(hmac('sha256', 'e2e-line-secret', body, 'base64')).expect(200);

    const ticket = (await api(app, alex).get(`/tickets?inbox_id=${inbox.id}`).expect(200)).body.data[0];
    expect(ticket.subject).toBe('E2E LINE hello');
    const reply = (await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'outgoing', content: 'Hi from OmniDesk' }).expect(201)).body;
    expect(reply.delivery_status).toBe('sent');
    const pushed = fake.calls.find((c) => c.path === '/line/v2/bot/message/push')!;
    expect(pushed.body).toEqual({ to: 'Ue2ecustomer1', messages: [{ type: 'text', text: 'Hi from OmniDesk' }] });
    expect(pushed.headers.authorization).toBe('Bearer good-token');
  });

  it('API channel: the key is shown once; your app sends messages in and gets signed replies', async () => {
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E My App', channel_type: 'api' }).expect(201)).body;
    const connected = (await api(app, alex).post(`/inboxes/${inbox.id}/connect`, { credentials: { webhook_url: `${FAKE_PROVIDER_URL}/my-app/hook` } }).expect(200)).body;
    apiInbox = { id: inbox.id, key: connected.inbox.channel_key, apiKey: connected.shown_once.api_key };
    expect(connected.webhook_url).toContain(`/webhooks/api/${apiInbox.key}`);
    expect(JSON.stringify((await api(app, alex).get(`/inboxes/${inbox.id}`).expect(200)).body)).not.toContain(apiInbox.apiKey); // never shown again

    await fromApp({ source_id: 'app-user-1', text: 'E2E from my app' }, 'wrong-key').expect(401);
    await fromApp({ source_id: 'app-user-1' }).expect(400); // no text
    const result = (await fromApp({ source_id: 'app-user-1', name: 'E2E App User', text: 'E2E from my app', external_id: 'e2e-app-1' }).expect(200)).body;
    expect((await fromApp({ source_id: 'app-user-1', text: 'E2E from my app', external_id: 'e2e-app-1' }).expect(200)).body).toEqual({ duplicate: true });

    await api(app, alex).post(`/tickets/${result.ticket_id}/messages`, { kind: 'outgoing', content: 'Thanks, we are on it' }).expect(201);
    const hook = fake.calls.filter((c) => c.path === '/my-app/hook').pop()!;
    expect(hook.body).toEqual({ event: 'message.created', inbox_key: apiInbox.key, to: 'app-user-1', text: 'Thanks, we are on it' });
    expect(hook.headers['x-synexadesk-signature']).toBe(`sha256=${hmac('sha256', apiInbox.apiKey, JSON.stringify(hook.body), 'hex')}`);
  });

  it('greeting for a new conversation, the away message outside business hours — neither counts as a reply', async () => {
    await api(app, alex).patch(`/inboxes/${apiInbox.id}`, { greeting_enabled: true, greeting_message: 'E2E Hi! We reply within the hour.', out_of_office_message: 'E2E We are closed now.' }).expect(200);
    const greeted = (await fromApp({ source_id: 'app-user-2', text: 'E2E first message' }).expect(200)).body;
    const greeting = (await messagesOf(greeted.ticket_id)).find((m) => m.kind === 'outgoing')!;
    expect(greeting).toMatchObject({ sender_type: 'system', content: 'E2E Hi! We reply within the hour.', delivery_status: 'sent' });
    const ticket = (await api(app, alex).get(`/tickets/${greeted.ticket_id}`).expect(200)).body;
    expect(ticket.waiting_since).not.toBeNull(); // still waiting for a person
    expect(ticket.first_replied_at).toBeNull();

    // Closed every day → the away message instead
    const closed = [0, 1, 2, 3, 4, 5, 6].map((day_of_week) => ({ day_of_week, is_open: false, opens_at: '09:00', closes_at: '18:00' }));
    await api(app, alex).patch(`/inboxes/${apiInbox.id}`, { business_hours_enabled: true, business_hours: closed }).expect(200);
    const away = (await fromApp({ source_id: 'app-user-3', text: 'E2E late question' }).expect(200)).body;
    expect((await messagesOf(away.ticket_id)).filter((m) => m.kind === 'outgoing').map((m) => m.content)).toEqual(['E2E We are closed now.']);
  });

  it('Super Admin → Settings: Meta verify token and app secret work without editing .env', async () => {
    const verify = (token: string) => http().get(`/webhooks/meta?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=4242`);
    await verify('e2e-from-super-admin').expect(403);
    await api(app, alex).put('/super-admin/settings/facebook', { values: { FB_VERIFY_TOKEN: 'e2e-from-super-admin', FB_APP_SECRET: 'e2e-sa-secret' } }).expect(200);
    await verify('e2e-from-super-admin').expect(200).expect('4242');
    await verify('e2e-verify').expect(200); // the .env one still works

    const raw = JSON.stringify({ object: 'page', entry: [] });
    const post = (secret: string) => http().post('/webhooks/meta').set('content-type', 'application/json').set('x-hub-signature-256', `sha256=${hmac('sha256', secret, raw, 'hex')}`).send(raw);
    await post('e2e-sa-secret').expect(200);
    await post('e2e-meta-secret').expect(200);
    await post('not-a-secret').expect(401);
  });
});
