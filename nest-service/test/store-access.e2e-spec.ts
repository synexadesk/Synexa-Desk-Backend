import { INestApplication } from '@nestjs/common';
import { ABC, ABC_COMPANY, ABC_INBOX, ACME, api, cleanUp, login, startApp } from './helpers';

const ACME_INBOX = 'e2000000-0000-0000-0000-000000000001'; // Acme Retail's website chat (demo data)

// The most important rule: one store can never see or touch another store's data
describe('Store isolation and roles', () => {
  let app: INestApplication;
  let alex: string; // administrator in ABC Fashion and Acme Retail
  let ali: string; // agent in ABC Fashion
  let omar: string; // administrator in Acme Retail only

  beforeAll(async () => {
    app = await startApp();
    [alex, ali, omar] = await Promise.all([
      login(app, 'alex@abcfashion.pk'),
      login(app, 'ali@abcfashion.pk'),
      login(app, 'omar@acmeretail.com'),
    ]);
    // One ticket in each store, so the checks below never depend on the demo tickets still being there
    await api(app, alex, ABC).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E ABC ticket' }).expect(201);
    await api(app, omar, ACME).post('/tickets', { inbox_id: ACME_INBOX, subject: 'E2E Acme ticket' }).expect(201);
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('needs the x-tenant-id header', () => api(app, alex, 'not-a-uuid').get('/tickets').expect(400));

  it('each store only sees its own tickets', async () => {
    const abc = await api(app, alex, ABC).get('/tickets').expect(200);
    const acme = await api(app, alex, ACME).get('/tickets').expect(200);
    const abcIds = abc.body.data.map((t: { id: string }) => t.id);
    const acmeIds = acme.body.data.map((t: { id: string }) => t.id);
    expect(abcIds.length).toBeGreaterThan(0);
    expect(acmeIds.length).toBeGreaterThan(0);
    expect(abcIds.filter((id: string) => acmeIds.includes(id))).toEqual([]);
  });

  it('a person from another store gets 403', () => api(app, omar, ABC).get('/tickets').expect(403));

  it("another store's record is simply not found", async () => {
    const abcTicket = (await api(app, alex, ABC).get('/tickets').expect(200)).body.data[0];
    await api(app, omar, ACME).get(`/tickets/${abcTicket.id}`).expect(404);
    await api(app, omar, ACME).patch(`/tickets/${abcTicket.id}`, { status: 'closed' }).expect(404);
  });

  it("can't link to another store's records by id", async () => {
    // ABC's company / inbox ids used inside Acme Retail
    await api(app, omar, ACME).post('/contacts', { name: 'E2E Sneaky', company_id: ABC_COMPANY }).expect(400);
    await api(app, omar, ACME).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Sneaky' }).expect(400);
  });

  it('agents cannot use administrator routes', async () => {
    await api(app, ali).patch('/account', { name: 'Hacked' }).expect(403);
    await api(app, ali).post('/labels', { title: 'e2e-agent' }).expect(403);
    await api(app, ali).post('/agents', { name: 'X', email: 'e2e-x@example.com' }).expect(403);
  });

  it('agents can still read and do their daily work', async () => {
    await api(app, ali).get('/labels').expect(200);
    await api(app, ali).get('/account').expect(200);
    await api(app, ali).patch('/agents/me', { availability: 'busy' }).expect(200);
  });
});
