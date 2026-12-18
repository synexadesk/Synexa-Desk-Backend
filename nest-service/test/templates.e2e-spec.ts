import { INestApplication } from '@nestjs/common';
import { InboundService } from '../src/modules/channels/inbound.service';
import { startFakeProvider } from './fake-provider';
import { ABC, adminDb, api, cleanUp, login, startApp } from './helpers';

// Part D (3): WhatsApp message templates — submit to Meta, sync the review status, send one after 24 hours
describe('WhatsApp templates', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;
  let ali: string;
  let inboxId: string;
  const templateCalls = () => fake.calls.filter((c) => c.path.endsWith('/message_templates'));

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
    inboxId = (await api(app, alex).post('/inboxes', { name: 'E2E WA Templates', channel_type: 'whatsapp' }).expect(201)).body.id;
  });
  afterAll(async () => {
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('needs a connected inbox with a Business Account ID; administrators only', async () => {
    const template = { inbox_id: inboxId, name: 'e2e_welcome', category: 'utility', body: 'Hello {{1}}, welcome!' };
    expect((await api(app, alex).post('/templates', template).expect(400)).body.message).toBe('Connect this WhatsApp inbox first');

    await api(app, alex).post(`/inboxes/${inboxId}/connect`, { credentials: { phone_number_id: 'e2e-tpl-phone', access_token: 'good-token' } }).expect(200);
    expect((await api(app, alex).post('/templates', template).expect(400)).body.message).toContain('Business Account ID');

    await api(app, alex)
      .post(`/inboxes/${inboxId}/connect`, { credentials: { phone_number_id: 'e2e-tpl-phone', access_token: 'good-token', business_account_id: 'waba-e2e' } })
      .expect(200);
    await api(app, ali).post('/templates', template).expect(403);
    await api(app, alex).post('/templates', { ...template, name: 'Has Spaces' }).expect(400);
  });

  it('create → sent to Meta for review; sync → the approved / rejected status from Meta', async () => {
    const created = (await api(app, alex).post('/templates', { inbox_id: inboxId, name: 'e2e_welcome', category: 'utility', body: 'Hello {{1}}, welcome!' }).expect(201)).body;
    expect(created).toMatchObject({ status: 'pending', language: 'en' });
    const sent = templateCalls().find((c) => c.method === 'POST')!;
    expect(sent.path).toBe('/graph/waba-e2e/message_templates');
    expect(sent.body).toMatchObject({ name: 'e2e_welcome', category: 'UTILITY', components: [{ type: 'BODY', example: { body_text: [['example 1']] } }] });

    const synced = (await api(app, alex).post('/templates/sync', { inbox_id: inboxId }).expect(200)).body;
    expect(synced.map((t: any) => [t.name, t.status, t.rejection_reason])).toEqual([
      ['e2e_big_sale', 'rejected', 'PROMOTIONAL'],
      ['e2e_order_shipped', 'approved', null],
      ['e2e_welcome', 'pending', null],
    ]);
    expect((await api(app, ali).get(`/templates?inbox_id=${inboxId}`).expect(200)).body).toHaveLength(3); // agents can see them
  });

  it('after 24 hours a normal reply fails, an approved template goes out with its values', async () => {
    const templates = (await api(app, alex).get(`/templates?inbox_id=${inboxId}`)).body;
    const shipped = templates.find((t: any) => t.name === 'e2e_order_shipped');
    const rejected = templates.find((t: any) => t.name === 'e2e_big_sale');

    const { ticket } = (await app.get(InboundService).receive({ inboxId, tenantId: ABC }, { sourceId: '923001112233', name: 'E2E Template Customer', text: 'E2E where is it?' })) as any;
    const db = await adminDb();
    await db.query(`UPDATE messages SET created_at = now() - interval '30 hours' WHERE ticket_id = $1`, [ticket.id]);
    await db.end();

    const reply = (await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'outgoing', content: 'Hello?' }).expect(201)).body;
    expect(reply.delivery_status).toBe('failed');

    await api(app, alex).post(`/tickets/${ticket.id}/messages/template`, { template_id: rejected.id }).expect(400);
    await api(app, alex).post(`/tickets/${ticket.id}/messages/template`, { template_id: shipped.id, params: ['Sara'] }).expect(400); // needs 2 values
    const message = (await api(app, alex).post(`/tickets/${ticket.id}/messages/template`, { template_id: shipped.id, params: ['Sara', '#1001'] }).expect(201)).body;
    expect(message).toMatchObject({ delivery_status: 'sent', content: 'Hi Sara, your order #1001 has shipped' });

    const out = fake.calls.filter((c) => c.path === '/graph/e2e-tpl-phone/messages').pop()!;
    expect(out.body).toEqual({
      messaging_product: 'whatsapp',
      to: '923001112233',
      type: 'template',
      template: { name: 'e2e_order_shipped', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Sara' }, { type: 'text', text: '#1001' }] }] },
    });
  });

  it('delete removes it at Meta too', async () => {
    const welcome = (await api(app, alex).get(`/templates?inbox_id=${inboxId}`)).body.find((t: any) => t.name === 'e2e_welcome');
    await api(app, alex).delete(`/templates/${welcome.id}`).expect(200);
    expect(templateCalls().some((c) => c.method === 'DELETE')).toBe(true);
    expect((await api(app, alex).get(`/templates?inbox_id=${inboxId}`)).body.map((t: any) => t.name)).toEqual(['e2e_big_sale', 'e2e_order_shipped']);
  });
});
