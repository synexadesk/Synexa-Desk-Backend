import { INestApplication } from '@nestjs/common';
import { ABC_COMPANY, api, cleanUp, login, startApp } from './helpers';

describe('Contacts', () => {
  let app: INestApplication;
  let alex: string; // administrator
  let ali: string; // agent

  beforeAll(async () => {
    app = await startApp();
    [alex, ali] = await Promise.all([login(app, 'alex@abcfashion.pk'), login(app, 'ali@abcfashion.pk')]);
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('create, search, labels, notes, delete', async () => {
    await api(app, ali).post('/contacts', { name: 'E2E Bad', email: 'not-an-email' }).expect(400);

    const contact = (
      await api(app, ali)
        .post('/contacts', { name: 'E2E Zainab', email: 'e2e-zainab@example.com', company_id: ABC_COMPANY, custom_attributes: { customer_tier: 'Gold' } })
        .expect(201)
    ).body;

    // search by email, any case
    const found = await api(app, ali).get('/contacts?search=E2E-ZAINAB').expect(200);
    expect(found.body.data.map((c: { id: string }) => c.id)).toEqual([contact.id]);

    // labels
    const label = (await api(app, alex).post('/labels', { title: 'e2e-wholesale' }).expect(201)).body;
    await api(app, ali).put(`/contacts/${contact.id}/labels`, { label_ids: [label.id] }).expect(200);
    const byLabel = await api(app, ali).get('/contacts?label=e2e-wholesale').expect(200);
    expect(byLabel.body.meta.total).toBe(1);

    // notes: Ali writes one, Alex (admin) may delete it, but an agent can't delete someone else's note
    const note = (await api(app, alex).post(`/contacts/${contact.id}/notes`, { body: 'Prefers WhatsApp' }).expect(201)).body;
    await api(app, ali).delete(`/contacts/${contact.id}/notes/${note.id}`).expect(403);
    await api(app, alex).delete(`/contacts/${contact.id}/notes/${note.id}`).expect(200);

    // the contact page
    const page = (await api(app, ali).get(`/contacts/${contact.id}`).expect(200)).body;
    expect(page.companies.id).toBe(ABC_COMPANY);
    expect(page.contact_labels[0].labels.title).toBe('e2e-wholesale');

    // only administrators delete contacts
    await api(app, ali).delete(`/contacts/${contact.id}`).expect(403);
    await api(app, alex).delete(`/contacts/${contact.id}`).expect(200);
  });

  it('pages through the list', async () => {
    const res = await api(app, ali).get('/contacts?per_page=2&page=1').expect(200);
    expect(res.body.data.length).toBeLessThanOrEqual(2);
    expect(res.body.meta).toMatchObject({ page: 1, per_page: 2 });
    await api(app, ali).get('/contacts?per_page=1000').expect(400); // max 100
  });
});
