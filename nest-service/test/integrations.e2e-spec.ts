import { INestApplication } from '@nestjs/common';
import { hmac } from '../src/common/security';
import { env } from '../src/config/env';
import { FAKE_PROVIDER_URL, startFakeProvider } from './fake-provider';
import { api, cleanUp, login, startApp } from './helpers';

// Settings → Integrations: webhooks (events to the store's server, signed) and dashboard apps
describe('Integrations', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string; // administrator
  let ali: string; // agent
  const HOOK = `${FAKE_PROVIDER_URL}/my-server/e2e-hook`;
  const ONLY_CONTACTS = `${FAKE_PROVIDER_URL}/my-server/e2e-contacts-only`;
  let secret: string;

  // Webhooks are sent in the background: wait until the store's server got one
  const received = async (path: string, event: string, match: (body: any) => boolean = () => true) => {
    for (let i = 0; i < 60; i++) {
      const call = fake.calls.find((c) => c.path === new URL(path).pathname && c.body?.event === event && match(c.body));
      if (call) return call;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`No ${event} webhook arrived at ${path}`);
  };

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('webhooks: administrators only; each gets its own secret; wrong addresses and events are refused', async () => {
    await api(app, ali).get('/integrations/webhooks').expect(403);
    await api(app, ali).post('/integrations/webhooks', { url: HOOK, events: ['ticket_created'] }).expect(403);

    const hook = (await api(app, alex).post('/integrations/webhooks', { url: HOOK, events: ['ticket_created', 'ticket_updated', 'ticket_solved', 'message_created', 'contact_created'] }).expect(201)).body;
    expect(hook.secret).toMatch(/^whsec_/);
    expect(hook).not.toHaveProperty('signing_secret_encrypted');
    secret = hook.secret;
    await api(app, alex).post('/integrations/webhooks', { url: ONLY_CONTACTS, events: ['contact_created'] }).expect(201);
    expect((await api(app, alex).get('/integrations/webhooks').expect(200)).body.map((h: any) => h.url)).toEqual(expect.arrayContaining([HOOK, ONLY_CONTACTS]));

    await api(app, alex).post('/integrations/webhooks', { url: 'ftp://example.com/x', events: ['ticket_created'] }).expect(400);
    await api(app, alex).post('/integrations/webhooks', { url: HOOK, events: ['ticket_exploded'] }).expect(400);
    await api(app, alex).post('/integrations/webhooks', { url: HOOK, events: [] }).expect(400);
  });

  it("in production only public https addresses are allowed (OmniDesk must not call its own network)", async () => {
    env.allowPrivateWebhookUrls = false; // as in production
    try {
      for (const url of ['http://example.com/hook', 'https://127.0.0.1/hook', 'https://localhost/hook', 'https://169.254.169.254/latest', 'https://10.0.0.5/x', 'https://[::1]/x']) {
        const refused = await api(app, alex).post('/integrations/webhooks', { url: url, events: ['ticket_created'] }).expect(400);
        expect(refused.body.message).toBe('Use an https:// address on the public internet');
      }
    } finally {
      env.allowPrivateWebhookUrls = true;
    }
  });

  it('ticket, message and contact events reach the server, signed with the secret', async () => {
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: 'e1000000-0000-0000-0000-000000000001', subject: 'E2E Webhook ticket' }).expect(201)).body;
    const created = await received(HOOK, 'ticket_created', (b) => b.ticket.id === ticket.id);
    expect(created.headers['x-synexadesk-event']).toBe('ticket_created');
    // The store's server checks: HMAC-SHA256(secret, raw body) = the signature
    expect(created.headers['x-synexadesk-signature']).toBe(`sha256=${hmac('sha256', secret, JSON.stringify(created.body), 'hex')}`);
    expect(created.body).toMatchObject({ store_id: '11111111-1111-1111-1111-111111111111', ticket: { number: ticket.number, subject: 'E2E Webhook ticket', status: expect.any(String) } });

    await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'note', content: 'E2E note for the webhook' }).expect(201);
    const note = await received(HOOK, 'message_created', (b) => b.message.content === 'E2E note for the webhook');
    expect(note.body).toMatchObject({ message: { kind: 'note', sender_type: 'member' }, ticket: { id: ticket.id } });

    await api(app, alex).patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(200);
    await received(HOOK, 'ticket_updated', (b) => b.ticket.id === ticket.id && b.ticket.status === 'solved');
    await received(HOOK, 'ticket_solved', (b) => b.ticket.id === ticket.id);

    const contact = (await api(app, alex).post('/contacts', { name: 'E2E Webhook Contact', email: 'e2e-webhook@example.com' }).expect(201)).body;
    await received(HOOK, 'contact_created', (b) => b.contact.id === contact.id);
    await received(ONLY_CONTACTS, 'contact_created', (b) => b.contact.id === contact.id);
    // The contacts-only webhook never got ticket events
    expect(fake.calls.filter((c) => c.path === '/my-server/e2e-contacts-only' && c.body.event !== 'contact_created')).toHaveLength(0);
  });

  it('each webhook shows its last result; "Send test" tells if the server answers', async () => {
    const hooks = (await api(app, alex).get('/integrations/webhooks').expect(200)).body;
    const hook = hooks.find((h: any) => h.url === HOOK);
    expect(hook).toMatchObject({ last_result: '200 OK', last_sent_at: expect.any(String) });

    expect((await api(app, alex).post(`/integrations/webhooks/${hook.id}/test`, {}).expect(200)).body).toEqual({ result: '200 OK' });
    await api(app, alex).patch(`/integrations/webhooks/${hook.id}`, { url: `${FAKE_PROVIDER_URL}/my-server/e2e-hook/down` }).expect(200);
    expect((await api(app, alex).post(`/integrations/webhooks/${hook.id}/test`, {}).expect(200)).body.result).toBe('500 Internal Server Error');

    await api(app, alex).delete(`/integrations/webhooks/${hook.id}`).expect(200);
    const audit = (await api(app, alex).get('/audit-logs').expect(200)).body.data;
    expect(audit.map((a: any) => a.action)).toEqual(expect.arrayContaining(['webhook.created', 'webhook.updated', 'webhook.test', 'webhook.deleted']));
  });

  it('dashboard apps: everyone sees them, administrators change them (https only)', async () => {
    await api(app, ali).post('/integrations/dashboard-apps', { name: 'E2E Orders', url: 'https://apps.example.com/orders' }).expect(403);
    const created = (await api(app, alex).post('/integrations/dashboard-apps', { name: 'E2E Orders', url: 'https://apps.example.com/orders' }).expect(201)).body;
    await api(app, alex).post('/integrations/dashboard-apps', { name: 'E2E Plain', url: 'http://apps.example.com' }).expect(400);

    expect((await api(app, ali).get('/integrations/dashboard-apps').expect(200)).body).toEqual([expect.objectContaining({ name: 'E2E Orders', url: 'https://apps.example.com/orders' })]);
    await api(app, alex).patch(`/integrations/dashboard-apps/${created.id}`, { name: 'E2E Order viewer' }).expect(200);
    expect((await api(app, ali).get('/integrations/dashboard-apps').expect(200)).body[0].name).toBe('E2E Order viewer');
    await api(app, alex).delete(`/integrations/dashboard-apps/${created.id}`).expect(200);
    expect((await api(app, ali).get('/integrations/dashboard-apps').expect(200)).body).toEqual([]);
  });
});
