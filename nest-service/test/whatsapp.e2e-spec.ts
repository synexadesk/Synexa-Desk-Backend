import { INestApplication } from '@nestjs/common';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { hmac } from '../src/common/security';
import { ACME, adminDb, agentSocket, api, cleanUp, login, startApp, waitFor } from './helpers';
import { startFakeProvider } from './fake-provider';

// The full journey on one channel: connect → customer writes → ticket (live) → reply → delivered / read
describe('WhatsApp channel', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;
  let socket: Socket;
  let inboxId: string;
  let ticketId: string;

  const PHONE_ID = 'e2e-wa-1098765';
  const CUSTOMER = '15550100101'; // a made-up number

  // A webhook body exactly like Meta sends it, signed with the (test) app secret
  const post = (body: object, signature?: string) => {
    const raw = JSON.stringify(body);
    return request(app.getHttpServer())
      .post('/webhooks/whatsapp')
      .set('content-type', 'application/json')
      .set('x-hub-signature-256', signature ?? `sha256=${hmac('sha256', 'e2e-meta-secret', raw, 'hex')}`)
      .send(raw);
  };
  const customerWrites = (id: string, text: string) => ({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: PHONE_ID },
      contacts: [{ profile: { name: 'E2E Sara' }, wa_id: CUSTOMER }],
      messages: [{ from: CUSTOMER, id, type: 'text', text: { body: text } }],
    } }] }],
  });
  const statusUpdate = (messageId: string, status: string) => ({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, statuses: [{ id: messageId, status, recipient_id: CUSTOMER }] } }] }],
  });
  const ticketsHere = async () => (await api(app, alex).get(`/tickets?inbox_id=${inboxId}`).expect(200)).body;

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    socket = await agentSocket(app, alex);
  });
  afterAll(async () => {
    socket?.disconnect();
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it("Meta's setup check answers only with the right verify token", async () => {
    const http = request(app.getHttpServer());
    await http.get('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=e2e-verify&hub.challenge=12345').expect(200).expect('12345');
    await http.get('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345').expect(403);
  });

  it('connect: keys are checked with Meta and saved encrypted (never shown)', async () => {
    inboxId = (await api(app, alex).post('/inboxes', { name: 'E2E WhatsApp', channel_type: 'whatsapp' }).expect(201)).body.id;

    await api(app, alex).post(`/inboxes/${inboxId}/connect`, { credentials: { phone_number_id: PHONE_ID } }).expect(400); // token missing
    const refused = await api(app, alex).post(`/inboxes/${inboxId}/connect`, { credentials: { phone_number_id: PHONE_ID, access_token: 'bad-token' } }).expect(400);
    expect(refused.body.message).toContain('Invalid OAuth access token');
    expect((await api(app, alex).get(`/inboxes/${inboxId}`)).body.connection_status).toBe('error');

    const res = await api(app, alex).post(`/inboxes/${inboxId}/connect`, { credentials: { phone_number_id: PHONE_ID, access_token: 'good-token' } }).expect(200);
    expect(res.body.inbox).toMatchObject({ connection_status: 'connected', channel_key: PHONE_ID, last_error: null });
    expect(res.body.inbox.config.phoneNumber).toBe('+92 300 0000000');
    expect(res.body.inbox.secrets_encrypted).toBeUndefined();
    expect(res.body.webhook_url).toBe('https://e2e.omnidesk.test/webhooks/whatsapp');

    const db = await adminDb();
    const row = await db.query('SELECT secrets_encrypted FROM inboxes WHERE id = $1', [inboxId]).finally(() => db.end());
    expect(row.rows[0].secrets_encrypted.toString('latin1')).not.toContain('good-token');
  });

  it('another store cannot connect the same number', async () => {
    const omar = await login(app, 'omar@acmeretail.com');
    const other = (await api(app, omar, ACME).post('/inboxes', { name: 'E2E WhatsApp copy', channel_type: 'whatsapp' }).expect(201)).body.id;
    await api(app, omar, ACME).post(`/inboxes/${other}/connect`, { credentials: { phone_number_id: PHONE_ID, access_token: 'good-token' } }).expect(409);
  });

  it('a webhook with a wrong signature is refused', async () => {
    await post(customerWrites('wamid.e2e.fake', 'hi'), 'sha256=00ff').expect(401);
  });

  it('a customer message becomes a ticket, shows up live, and is saved only once', async () => {
    const live = waitFor(socket, 'message.created', (m: any) => m.external_id === 'wamid.e2e.in1');
    await post(customerWrites('wamid.e2e.in1', 'Where is my order 4821?')).expect(200);
    expect((await live).content).toBe('Where is my order 4821?');

    await post(customerWrites('wamid.e2e.in1', 'Where is my order 4821?')).expect(200); // Meta sends it again

    const tickets = await ticketsHere();
    expect(tickets.meta.total).toBe(1);
    ticketId = tickets.data[0].id;
    expect(tickets.data[0].contacts).toMatchObject({ name: 'E2E Sara', phone: `+${CUSTOMER}` });
    const incoming = (await api(app, alex).get(`/tickets/${ticketId}/messages`)).body.filter((m: any) => m.kind === 'incoming');
    expect(incoming).toHaveLength(1);
  });

  it('the agent reply goes to WhatsApp; delivered / read come back and only move forward', async () => {
    const reply = (await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'It ships today' }).expect(201)).body;
    expect(reply.delivery_status).toBe('sent');
    expect(reply.external_id).toMatch(/^wamid\.e2e\.out/);

    const call = fake.calls.find((c) => c.path === `/graph/${PHONE_ID}/messages`)!;
    expect(call.headers.authorization).toBe('Bearer good-token'); // the saved key was decrypted correctly
    expect(call.body).toMatchObject({ messaging_product: 'whatsapp', to: CUSTOMER, type: 'text', text: { body: 'It ships today' } });

    await post(statusUpdate(reply.external_id, 'read')).expect(200);
    await post(statusUpdate(reply.external_id, 'delivered')).expect(200); // arrives late: must not go back
    const saved = (await api(app, alex).get(`/tickets/${ticketId}/messages`)).body.find((m: any) => m.id === reply.id);
    expect(saved.delivery_status).toBe('read');
  });

  it('after 24 hours a reply fails with a clear reason, and can be sent again later', async () => {
    const db = await adminDb();
    await db.query(`UPDATE messages SET created_at = now() - interval '25 hours' WHERE ticket_id = $1 AND kind = 'incoming'`, [ticketId]).finally(() => db.end());

    const late = (await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'Sorry for the wait' }).expect(201)).body;
    expect(late.delivery_status).toBe('failed');
    expect(late.content_attributes.error).toContain('24 hours');

    await post(customerWrites('wamid.e2e.in2', 'Hello?')).expect(200); // the customer writes → the window opens again
    const retried = (await api(app, alex).post(`/tickets/${ticketId}/messages/${late.id}/retry`).expect(200)).body;
    expect(retried.delivery_status).toBe('sent');
    expect(retried.content_attributes.error).toBeUndefined();
    await api(app, alex).post(`/tickets/${ticketId}/messages/${late.id}/retry`).expect(409); // only failed replies
  });

  it('solved → the next message reopens it; closed → a new follow-up ticket', async () => {
    await api(app, alex).patch(`/tickets/${ticketId}`, { status: 'solved' }).expect(200);
    await post(customerWrites('wamid.e2e.in3', 'One more question')).expect(200);
    expect((await api(app, alex).get(`/tickets/${ticketId}`)).body.status).toBe('open');

    await api(app, alex).patch(`/tickets/${ticketId}`, { status: 'closed' }).expect(200);
    await post(customerWrites('wamid.e2e.in4', 'New problem')).expect(200);
    const tickets = await ticketsHere();
    expect(tickets.meta.total).toBe(2);
    const followUp = tickets.data.find((t: any) => t.id !== ticketId);
    expect(followUp.follow_up_of_id).toBe(ticketId);
  });

  it('after disconnect, messages for this number are ignored', async () => {
    const res = await api(app, alex).post(`/inboxes/${inboxId}/disconnect`).expect(200);
    expect(res.body).toMatchObject({ connection_status: 'disconnected', channel_key: null });
    await post(customerWrites('wamid.e2e.in5', 'Anyone there?')).expect(200);
    expect((await ticketsHere()).meta.total).toBe(2);
  });
});
