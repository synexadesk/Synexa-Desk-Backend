import { INestApplication } from '@nestjs/common';
import { io } from 'socket.io-client';
import request from 'supertest';
import { InboundService } from '../src/modules/channels/inbound.service';
import { ABC, ABC_INBOX, api, baseUrl, cleanUp, login, startApp, waitFor } from './helpers';

// Part E: companies, segments, CSV import, merging contacts and "active now"
describe('Companies, segments, import, merge and active contacts', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  const http = () => request(app.getHttpServer());
  const newContact = async (body: object) => (await api(app, alex).post('/contacts', body).expect(201)).body;

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('companies: a work email joins its company by itself; deleting a company keeps its contacts', async () => {
    const company = (await api(app, ali).post('/companies', { name: 'E2E Noor Boutique', domain: 'e2e-noor.pk' }).expect(201)).body;
    await api(app, ali).post('/companies', { name: 'E2E Bad', domain: 'not a domain' }).expect(400);

    const sara = await newContact({ name: 'E2E Sara', email: 'sara@E2E-NOOR.pk' });
    expect(sara.company_id).toBe(company.id);
    const gmail = await newContact({ name: 'E2E Gmail', email: 'someone@gmail.com' });
    expect(gmail.company_id).toBeNull();

    // A customer writing in for the first time (email channel) joins it too
    const { ticket } = (await app.get(InboundService).receive(
      { inboxId: 'e1000000-0000-0000-0000-000000000005', tenantId: ABC },
      { sourceId: 'buyer@e2e-noor.pk', name: 'E2E Buyer', email: 'buyer@e2e-noor.pk', text: 'E2E order question', subject: 'E2E order question' },
    )) as any;
    expect((await api(app, alex).get(`/contacts/${ticket.contact_id}`)).body.company_id).toBe(company.id);

    const listed = (await api(app, ali).get('/companies?search=e2e-noor').expect(200)).body.data;
    expect(listed).toEqual([expect.objectContaining({ name: 'E2E Noor Boutique', _count: { contacts: 2 } })]);
    const detail = (await api(app, ali).get(`/companies/${company.id}`).expect(200)).body;
    expect(detail.contacts.map((c: any) => c.name)).toEqual(['E2E Buyer', 'E2E Sara']);
    expect((await api(app, alex).get(`/contacts?company_id=${company.id}`)).body.meta.total).toBe(2);

    await api(app, ali).delete(`/companies/${company.id}`).expect(403); // administrators only
    await api(app, alex).delete(`/companies/${company.id}`).expect(200);
    expect((await api(app, alex).get(`/contacts/${sara.id}`).expect(200)).body.company_id).toBeNull();
  });

  it('segments: saved filters (label + city), used by the contact list', async () => {
    const vip = (await api(app, alex).post('/labels', { title: 'e2e-vip' }).expect(201)).body;
    const lahoreVip = await newContact({ name: 'E2E Lahore VIP', city: 'Lahore' });
    await newContact({ name: 'E2E Lahore Normal', city: 'Lahore' });
    const karachiVip = await newContact({ name: 'E2E Karachi VIP', city: 'Karachi' });
    for (const c of [lahoreVip, karachiVip]) await api(app, alex).put(`/contacts/${c.id}/labels`, { label_ids: [vip.id] }).expect(200);

    await api(app, alex).post('/segments', { name: 'E2E Nothing', filter: { label: ' ', city: '' } }).expect(400);
    const segment = (await api(app, alex).post('/segments', { name: 'E2E Lahore VIPs', filter: { label: 'e2e-vip', city: 'lahore' } }).expect(201)).body;
    expect(segment.filter).toEqual({ label: 'e2e-vip', city: 'lahore' });

    const inSegment = (await api(app, alex).get(`/contacts?segment_id=${segment.id}`).expect(200)).body.data;
    expect(inSegment.map((c: any) => c.name)).toEqual(['E2E Lahore VIP']);
    expect((await api(app, alex).get('/contacts?city=LAHORE&search=E2E').expect(200)).body.meta.total).toBe(2);
    expect((await api(app, alex).get('/segments').expect(200)).body.some((s: any) => s.id === segment.id)).toBe(true);
    await api(app, alex).delete(`/segments/${segment.id}`).expect(200);
  });

  it('CSV import: new rows are added, existing ones skipped, wrong ones counted', async () => {
    await newContact({ name: 'E2E Already Here', email: 'e2e-here@example.com' });
    const result = (
      await api(app, alex)
        .post('/contacts/import', {
          file_name: 'e2e-customers.csv',
          rows: [
            { name: 'E2E Imported One', email: 'e2e-one@example.com', city: 'Multan' },
            { name: 'E2E Imported Two', phone: '+92 300 7654321' },
            { name: 'E2E Duplicate', email: 'E2E-HERE@example.com' }, // same email, other case
            { name: 'E2E Bad Email', email: 'not-an-email' },
            {}, // empty
          ],
        })
        .expect(201)
    ).body;
    expect(result).toMatchObject({ status: 'completed', total_rows: 5, imported_rows: 2, skipped_rows: 1, invalid_rows: 2 });
    expect((await api(app, alex).get('/contacts?search=E2E Imported').expect(200)).body.meta.total).toBe(2);
    expect((await api(app, alex).get('/contacts/imports').expect(200)).body[0]).toMatchObject({ id: result.id, file_name: 'e2e-customers.csv' });
  });

  it('merge: tickets, channels, notes and labels move to the kept contact; empty fields are filled', async () => {
    const label = (await api(app, alex).post('/labels', { title: 'e2e-merged' }).expect(201)).body;
    const keep = await newContact({ name: 'E2E Keep Me', email: 'e2e-keep@example.com' });
    const ticketA = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E keep ticket', contact_id: keep.id }).expect(201)).body;

    // The same person on WhatsApp: another contact with a phone, a ticket, a note and a label
    const { ticket: ticketB } = (await app.get(InboundService).receive({ inboxId: ABC_INBOX, tenantId: ABC }, { sourceId: '923009990000', name: 'E2E Other Me', phone: '+923009990000', text: 'E2E from WhatsApp' })) as any;
    const otherId = ticketB.contact_id;
    await api(app, alex).post(`/contacts/${otherId}/notes`, { body: 'Prefers WhatsApp' }).expect(201);
    await api(app, alex).put(`/contacts/${otherId}/labels`, { label_ids: [label.id] }).expect(200);

    await api(app, alex).post(`/contacts/${keep.id}/merge`, { other_contact_id: keep.id }).expect(400);
    const merged = (await api(app, alex).post(`/contacts/${keep.id}/merge`, { other_contact_id: otherId }).expect(200)).body;
    expect(merged).toMatchObject({ name: 'E2E Keep Me', email: 'e2e-keep@example.com', phone: '+923009990000' });

    await api(app, alex).get(`/contacts/${otherId}`).expect(404);
    const kept = (await api(app, alex).get(`/contacts/${keep.id}`).expect(200)).body;
    expect(kept.tickets.map((t: any) => t.id).sort()).toEqual([ticketA.id, ticketB.id].sort());
    expect(kept.contact_notes.map((n: any) => n.body)).toEqual(['Prefers WhatsApp']);
    expect(kept.contact_labels.map((l: any) => l.labels.title)).toEqual(['e2e-merged']);

    // The WhatsApp number now reaches the kept contact
    const { ticket: again } = (await app.get(InboundService).receive({ inboxId: ABC_INBOX, tenantId: ABC }, { sourceId: '923009990000', text: 'E2E me again' })) as any;
    expect(again.contact_id).toBe(keep.id);
  });

  it('active now: a customer with the website chat open', async () => {
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Active Web', channel_type: 'web' }).expect(201)).body;
    const visitorToken = (await http().post('/widget/sessions').send({ token: inbox.channel_key, name: 'E2E Online Visitor' }).expect(201)).body.visitor_token;
    const visitor = io(`${baseUrl(app)}/widget`, { auth: { token: inbox.channel_key, visitor_token: visitorToken }, transports: ['websocket'], forceNew: true });
    await waitFor(visitor, 'ready');

    const online = (await api(app, alex).get('/contacts/active').expect(200)).body;
    expect(online.map((c: any) => c.name)).toContain('E2E Online Visitor');

    visitor.disconnect();
    await new Promise((r) => setTimeout(r, 300));
    expect((await api(app, alex).get('/contacts/active').expect(200)).body.map((c: any) => c.name)).not.toContain('E2E Online Visitor');
  });
});
